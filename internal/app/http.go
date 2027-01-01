// 作者：Lethe；创建日期：2026-10-12。
package app

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"autoship/internal/transport"
	"golang.org/x/crypto/bcrypt"
)

type session struct {
	User         User
	Expires      time.Time
	PasswordMark string // 签发时密码哈希的摘要；为空表示仅存在于内存的会话
	Kind         string // remember 表示仅用于主动登录的设备凭证，不能直接访问业务接口
	Device       sessionDeviceMeta
}
type attempt struct {
	Count int
	Since time.Time
}
type App struct {
	serverUpdate *serverUpdateState              // 私有部署更新状态与优雅退出通知
	workspaces   *workspaceState                 // 组织与邀请元数据
	desktopCodes map[string]desktopAuthorization // 一次性桌面授权码，由会话锁保护
	points       *pointsState                    // 积分规则与账本状态

	distribution *distributionState            // GitHub 发布目录与加速线路缓存
	relay        *relayState                   // 官方多中继池注册与发现状态
	routeTableMu sync.Mutex                    // 保护本实例接口能力映射
	routeTable   []routePermission             // 本实例接口能力映射
	aiCancels    map[string]context.CancelFunc // 智能体停止入口，由应用互斥锁保护
	handlerOnce  sync.Once                     // 路由仅构建一次，智能体复用权限入口
	handler      http.Handler                  // 浏览器与固定智能体工具共用业务处理器

	terminalCounts map[string]int                  // 每个账号的活动终端数量
	fileSessions   map[string]*terminalFileSession // 仅在对应终端存活期间可用的文件通道
	backupBusy     map[string]bool                 // 与发布任务共用存储锁保护的备份维护状态
	releaseWake    map[string]chan struct{}        // 服务器发布队列的状态变更通知，由存储锁保护
	store          *Store
	mu             sync.Mutex
	sessions       map[string]session // 以令牌摘要为键，原始令牌只存在于浏览器 Cookie
	attempts       map[string]attempt
	trustedProxies []*net.IPNet      // 可采用转发头识别真实来源的反向代理
	databaseBusy   map[string]string // 正在执行发布变更、恢复或删除备份的数据库连接及用途
	webDir          string
	indexCacheMu    sync.RWMutex
	indexCacheMod   time.Time
	indexCacheSize  int64
	indexCacheBytes []byte
	secure          bool
	localToken     string           // 本机 Sidecar 模式免密鉴权令牌，仅存于内存
	collab         *collabDB        // 协作数据库：角色授权、项目进度、审批与通知
	accountMu      sync.Mutex       // 账号生命周期与角色绑定的串行协调入口
	now            func() time.Time // 业务时钟，测试可替换
	schedulerWake  chan struct{}    // 唤醒提醒与外部投递调度
	// externalSender 外部渠道发送器，默认复用现有通知发送；测试替换为模拟渠道。
	externalSender       func(ctx context.Context, channel NotificationChannel, title, body string, data map[string]any) error
	remoteSyncState      map[string]remoteSyncBackoff                                                                         // 远端离线定时任务同步退避状态，由 a.mu 保护
	remoteScheduleRunner func(ctx context.Context, s Server, action string, req map[string]any) (remoteScheduleResult, error) // 远端调度脚本调用钩子，默认走 SSH，测试可替换
	commercial           *commercialState                                                                                     // 云端模式邮箱验证码、限流与签名密钥缓存
	publicMetaState      *publicMetaState                                                                                     // 图形验证码与 GitHub 星标缓存
	emailSender          func(cfg resolvedSMTP, to, subject, body string) error                                               // 邮件发送钩子，默认走真实 SMTP，测试可替换
}

func New(dir, webDir string) (*App, error) {
	s, err := OpenStore(dir)
	if err != nil {
		return nil, err
	}
	proxies, err := parseTrustedProxies(os.Getenv("AUTOSHIP_TRUSTED_PROXIES"))
	if err != nil {
		return nil, err
	}
	a := &App{backupBusy: map[string]bool{}, store: s, sessions: map[string]session{}, attempts: map[string]attempt{}, trustedProxies: proxies, webDir: webDir, secure: os.Getenv("AUTOSHIP_SECURE_COOKIE") == "true", localToken: os.Getenv("AUTOSHIP_LOCAL_TOKEN"),
		now: func() time.Time { return time.Now().UTC() }, schedulerWake: make(chan struct{}, 1), commercial: newCommercialState(), emailSender: sendSMTPEmail}
	a.externalSender = a.sendNotification
	// 协作数据库迁移、预置角色与旧账号导入必须在接收请求前完成；任一失败拒绝启动，不能降级成全部放行。
	if a.collab, err = openCollabDB(dir); err != nil {
		return nil, err
	}
	if err = a.initCollaboration(); err != nil {
		_ = a.collab.close()
		return nil, err
	}
	if err = a.recoverPointsTransaction(); err != nil {
		_ = a.collab.close()
		return nil, err
	}
	if err = a.initWorkspaces(); err != nil {
		_ = a.collab.close()
		return nil, err
	}
	a.loadSessions()
	if err = a.recoverAccountOperations(); err != nil {
		_ = a.collab.close()
		return nil, err
	}
	return a, nil
}
func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}
func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	return decodeLimit(w, r, v, 128<<10)
}

// decodeLimit 用于确需携带较大正文的接口，例如附带 SQL 脚本的发布请求。
func decodeLimit(w http.ResponseWriter, r *http.Request, v any, limit int64) bool {
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(v); err != nil {
		fail(w, 400, "请求参数无效")
		return false
	}
	if decoder.Decode(&struct{}{}) != io.EOF {
		fail(w, 400, "请求只能包含一个 JSON 对象")
		return false
	}
	return true
}

// hasValidLocalToken 使用常量时间比较校验本机 Sidecar 请求头令牌，防止计时侧信道泄露。
func (a *App) hasValidLocalToken(r *http.Request) bool {
	if a.localToken == "" {
		return false
	}
	provided := r.Header.Get("X-AutoShip-Local-Token")
	if len(provided) != len(a.localToken) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(provided), []byte(a.localToken)) == 1
}

// localAdminUser 返回本机 Sidecar 模式对应的有效管理员账号，优先选用内置 local-admin。
func (a *App) localAdminUser(ctx context.Context) (User, bool) {
	a.store.mu.RLock()
	users := append([]User(nil), a.store.state.Users...)
	a.store.mu.RUnlock()
	var fallback User
	hasFallback := false
	for _, account := range users {
		if a.accountState(ctx, account.ID) != "active" {
			continue
		}
		account.PasswordHash = ""
		if account.Username == "local-admin" {
			return account, true
		}
		if !hasFallback && account.Role == "admin" {
			fallback, hasFallback = account, true
		}
	}
	if hasFallback {
		return fallback, true
	}
	for _, account := range users {
		if a.accountState(ctx, account.ID) != "active" {
			continue
		}
		z, err := a.loadAuthz(ctx, account.ID)
		if err == nil && z.Super {
			account.PasswordHash = ""
			return account, true
		}
	}
	return User{}, false
}

func (a *App) user(r *http.Request) (User, bool) {
	if u, ok := r.Context().Value(userContextKey{}).(User); ok {
		a.recordDAU(r, u.ID)
		return u, true
	}
	// 后台身份只能通过私有上下文传递，后续仍实时核对账号和权限。
	actor, internal := r.Context().Value(aiActorContextKey{}).(string)
	if !internal && a.hasValidLocalToken(r) {
		u, ok := a.localAdminUser(r.Context())
		if ok {
			a.recordDAU(r, u.ID)
		}
		return u, ok
	}
	var s session
	if internal {
		s.User.ID = actor
	} else {
		token := ""
		if header := r.Header.Get("Authorization"); strings.HasPrefix(header, "Bearer ") {
			token = strings.TrimSpace(strings.TrimPrefix(header, "Bearer "))
		} else if cookie, err := r.Cookie("autoship_session"); err == nil {
			token = cookie.Value
		}
		if token == "" {
			return User{}, false
		}
		key := sessionKey(token)
		a.mu.Lock()
		var exists bool
		s, exists = a.sessions[key]
		now := a.sessionNow()
		if !exists || !now.Before(s.Expires) || s.Kind != "" {
			delete(a.sessions, key)
			a.mu.Unlock()
			return User{}, false
		}
		// 每 2 分钟刷新一次设备活跃时间，供个人控制台设备列表展示。
		if s.Device.LastActive.IsZero() || now.Sub(s.Device.LastActive) >= 2*time.Minute {
			if s.Device.DeviceName == "" {
				s.Device = parseClientDeviceMeta(r, a.clientIP(r), now)
			} else {
				s.Device.LastActive = now
			}
			a.sessions[key] = s
		}
		a.mu.Unlock()
	}
	ok := false
	// 每次鉴权使用当前账号资料，账号移除或角色调整后不沿用登录时的旧权限。
	a.store.mu.RLock()
	var found User
	ok = false
	for _, account := range a.store.state.Users {
		if account.ID == s.User.ID {
			if account.Disabled {
				break
			}
			// 密码重置后旧会话立即失效，即使撤销会话时写盘失败、重启后恢复了旧记录。
			if s.PasswordMark != "" && passwordMark(account.PasswordHash) != s.PasswordMark {
				break
			}
			account.PasswordHash = ""
			found, ok = account, true
			break
		}
	}
	a.store.mu.RUnlock()
	// 账号生命周期非有效状态（停用中、已停用、删除中、未迁移）一律视为未登录。
	if !ok || a.accountState(r.Context(), found.ID) != "active" {
		return User{}, false
	}
	a.recordDAU(r, found.ID)
	return found, true
}
func (a *App) Handler() http.Handler {
	a.handlerOnce.Do(func() { a.handler = a.newHandler() })
	return a.handler
}

func (a *App) newHandler() http.Handler {
	m := http.NewServeMux()
	// 路由与能力映射集中注册：进入处理器前校验登录、能力及路径中的服务器、数据库、任务范围。
	rt := func(pattern, perm string, h http.HandlerFunc) { a.route(m, pattern, perm, h) }
	a.RegisterAI(m)
	a.RegisterChangelog(m)
	a.registerDatabase(m)
	a.registerCollaboration(m)
	a.registerCommercial(m)
	a.registerDAU(m)
	a.registerOAuthAndProfile(m)
	a.registerWorkspace(m)
	a.registerDesktopAuth(m)
	a.registerServerUpdates(m)
	a.registerAnnouncementsAndRelayPing(m)
	a.registerPluginSaves(m)
	a.registerArcadeCloud(m)
	rt("GET /api/my-notifications", "", a.listMyNotifications)
	rt("POST /api/my-notifications", "", a.updateMyNotifications)
	m.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]string{"status": "ok", "version": a.serverVersion()})
	})
	m.HandleFunc("GET /api/version", a.releaseVersionHTTP)
	m.HandleFunc("GET /api/desktop-downloads", a.desktopDownloadsHTTP)
	m.HandleFunc("GET /api/distribution/resolve", a.distributionResolveHTTP)
	m.HandleFunc("GET /api/distribution/public-config", a.publicDistributionConfigHTTP)
	m.HandleFunc("GET /api/admin/commercial/distribution", a.adminDistributionHTTP)
	m.HandleFunc("POST /api/admin/commercial/distribution", a.adminDistributionHTTP)
	m.HandleFunc("POST /api/admin/commercial/distribution/refresh", a.adminDistributionRefreshHTTP)
	m.HandleFunc("GET /api/public/changelog", a.publicChangelogHTTP)
	m.HandleFunc("GET /api/public/community", a.publicCommunityHTTP)
	m.HandleFunc("GET /api/public/seasonal", a.publicSeasonalHTTP)
	m.HandleFunc("GET /api/admin/commercial/community", a.adminCommunityGetHTTP)
	m.HandleFunc("POST /api/admin/commercial/community", a.adminCommunitySaveHTTP)
	m.HandleFunc("GET /api/admin/commercial/seasonal", a.adminSeasonalGetHTTP)
	m.HandleFunc("POST /api/admin/commercial/seasonal", a.adminSeasonalSaveHTTP)
	m.HandleFunc("GET /api/account/relays", a.accountRelaysHTTP)
	m.HandleFunc("POST /api/account/relays", a.accountRelaysHTTP)
	m.HandleFunc("PATCH /api/account/relays/{id}", a.accountRelayItemHTTP)
	m.HandleFunc("DELETE /api/account/relays/{id}", a.accountRelayItemHTTP)
	m.HandleFunc("GET /api/relay/nodes", a.relayNodesPublicHTTP)
	m.HandleFunc("POST /api/relay/heartbeat", a.relayHeartbeatHTTP)
	m.HandleFunc("GET /api/admin/commercial/relays", a.adminRelaysHTTP)
	m.HandleFunc("POST /api/admin/commercial/relays", a.adminRelaysHTTP)
	m.HandleFunc("PATCH /api/admin/commercial/relays/{id}", a.adminRelayItemHTTP)
	m.HandleFunc("DELETE /api/admin/commercial/relays/{id}", a.adminRelayItemHTTP)
	m.HandleFunc("GET /desktop-updates/", a.desktopUpdatesHTTP)
	m.HandleFunc("GET /plugin-market/", a.pluginMarketHTTP)
	m.HandleFunc("GET /theme-market/", a.themeMarketHTTP)
	m.HandleFunc("GET /api/plugin-market", a.pluginMarketInfoHTTP)
	m.HandleFunc("GET /api/plugin-market/catalog", a.pluginMarketCatalogHTTP)
	m.HandleFunc("POST /api/login", a.login)
	m.HandleFunc("GET /api/login/remembered", a.rememberedLoginHTTP)
	m.HandleFunc("POST /api/login/forget", a.forgetLoginHTTP)
	m.HandleFunc("POST /api/logout", func(w http.ResponseWriter, r *http.Request) {
		if c, e := r.Cookie("autoship_session"); e == nil {
			a.mu.Lock()
			delete(a.sessions, sessionKey(c.Value))
			a.persistSessionsLocked("退出登录")
			a.mu.Unlock()
		}
		http.SetCookie(w, &http.Cookie{Name: "autoship_session", Value: "", Path: "/", MaxAge: -1, HttpOnly: true, SameSite: http.SameSiteStrictMode, Secure: a.secure})
		writeJSON(w, 200, map[string]bool{"ok": true})
	})
	m.HandleFunc("GET /api/me", func(w http.ResponseWriter, r *http.Request) {
		u, ok := a.require(w, r, "")
		if !ok {
			return
		}
		z, err := a.authzFor(r, u.ID)
		if err != nil {
			failErr(w, err)
			return
		}
		a.store.mu.RLock()
		avatar := u.Avatar
		for _, acct := range a.store.state.Users {
			if acct.ID == u.ID {
				avatar = acct.Avatar
				break
			}
		}
		sub := a.effectiveEntitlementsLocked(u, a.now())
		licStatus := a.evaluateInstalledLicenseLocked(a.now())
		a.store.mu.RUnlock()
		payload := map[string]any{
			"id":                  u.ID,
			"username":            u.Username,
			"name":                u.Name,
			"email":               u.Email,
			"avatar":              avatar,
			"plan":                sub.Plan,
			"entitlements":        sub.Entitlements,
			"licenseStatus":       licStatus,
			"role":                u.Role,
			"isSuper":             z.Super || u.Role == "admin",
			"cloudMode":           isCloudMode(),
			"serverUpdateEnabled": serverUpdateEnabled,
			"permissionVersion":   a.permissionVersion(r, u.ID, z),
		}
		if a.hasValidLocalToken(r) {
			payload["localMode"] = true
		}
		writeJSON(w, 200, payload)
	})
	rt("GET /api/notifications", "notification.manage", a.listNotifications)
	rt("POST /api/notifications", "notification.manage", a.saveNotification)
	rt("DELETE /api/notifications/{id}", "notification.manage", a.deleteNotification)
	rt("POST /api/notifications/{id}/test", "notification.manage", a.testNotification)
	rt("POST /api/servers/{id}/terminal/check", "terminal.connect", a.terminalCheckHTTP)
	rt("GET /api/servers/{id}/terminal", "terminal.connect", a.terminalHTTP)
	rt("GET /api/servers/{id}/files", "terminal.files.view", a.listFilesHTTP)
	rt("POST /api/servers/{id}/files", "terminal.files.view", a.manageFilesHTTP)
	rt("GET /api/servers/{id}/scripts", "script.view", a.listScriptsHTTP)
	rt("POST /api/servers/{id}/scripts", "script.save", a.bindScriptHTTP)
	rt("DELETE /api/servers/{id}/scripts/{script}", "script.save", a.unbindScriptHTTP)
	rt("POST /api/servers/{id}/scripts/{script}/read", "script.view", a.readScriptHTTP)
	rt("POST /api/servers/{id}/scripts/{script}/content", "script.save", a.saveScriptHTTP)
	rt("POST /api/servers/{id}/scripts/{script}/run", "script.execute", a.runScriptHTTP)
	rt("POST /api/servers/{id}/compose-release", "container.release", a.composeReleaseHTTP)
	rt("POST /api/servers/{id}/jar-batch-release", "container.release", a.jarBatchReleaseHTTP)
	rt("POST /api/servers/{id}/jar-reuse-check", "container.release", a.jarReuseCheckHTTP)
	rt("GET /api/servers", "server.view", a.listServers)
	rt("POST /api/servers", "server.manage", a.saveServer)
	rt("DELETE /api/servers/{id}", "server.manage", a.deleteWorkspaceServerHTTP)
	rt("POST /api/servers/probe", "server.manage", a.probe)
	rt("POST /api/servers/{id}/test-connection", "server.test", a.testServerConnection)
	rt("POST /api/servers/{id}/discover", "server.view", a.discoverHTTP)
	rt("GET /api/servers/{id}/discovery", "server.view", a.cachedDiscoveryHTTP)
	rt("GET /api/servers/{id}/environment/recommendations", "server.view", a.envRecommendationsHTTP)
	rt("POST /api/servers/{id}/environment/install", "server.env.install", a.envInstallHTTP)
	rt("GET /api/servers/{id}/container-stats", "container.view", a.containerStatsHTTP)
	rt("GET /api/servers/{id}/container-networks", "container.view", a.containerNetworksHTTP)
	rt("POST /api/servers/{id}/containers", "container.release", a.createContainerHTTP)
	rt("POST /api/servers/{id}/container-control", "container.control", a.containerControlHTTP)
	rt("POST /api/servers/{id}/container-build-repair", "container.release", a.repairContainerBuildHTTP)
	rt("GET /api/servers/{id}/docker-cleanup", "container.view", a.dockerCleanupPreviewHTTP)
	rt("POST /api/servers/{id}/docker-cleanup", "container.cleanup", a.dockerCleanupHTTP)
	rt("POST /api/servers/{id}/site-notes", "site.note", a.saveSiteNote)
	rt("POST /api/servers/{id}/trust-site-root", "server.manage", a.trustSiteRootHTTP)
	rt("GET /api/servers/{id}/backups", "backup.view", a.listBackups)
	rt("GET /api/servers/{id}/backup-policy", "backup.view", a.getBackupPolicy)
	rt("POST /api/servers/{id}/backup-policy", "backup.delete", a.saveBackupPolicy)
	rt("POST /api/servers/{id}/backups/cleanup", "backup.delete", a.cleanupBackupsHTTP)
	rt("DELETE /api/servers/{id}/backups/{task}", "backup.delete", a.deleteBackupHTTP)
	rt("GET /api/servers/{id}/directory-mounts", "container.view", a.getDirectoryMounts)
	rt("POST /api/servers/{id}/directory-mounts", "container.mounts.manage", a.saveDirectoryMounts)
	rt("GET /api/artifacts", "artifact.view", a.listArtifacts)
	rt("POST /api/artifacts", "artifact.upload", a.upload)
	rt("POST /api/artifacts/import-local", "artifact.upload", a.importLocalArtifactHTTP)
	rt("DELETE /api/artifacts/{id}", "artifact.delete", a.deleteArtifactHTTP)
	rt("GET /api/artifact-policy", "artifact.view", a.getArtifactPolicy)
	rt("POST /api/artifact-policy", "artifact.delete", a.saveArtifactPolicy)
	rt("POST /api/artifacts/cleanup", "artifact.delete", a.cleanupArtifactsHTTP)
	m.HandleFunc("POST /api/local-sync/servers", a.syncLocalServersHTTP)
	m.HandleFunc("POST /api/local-sync/credentials/{id}", a.saveLocalCredentialsHTTP)
	m.HandleFunc("GET /api/local-sync/credentials-status", a.localCredentialsStatusHTTP)
	rt("POST /api/tasks/report-local", "", a.reportLocalTaskHTTP)
	rt("POST /api/local-access/check", "", a.checkLocalAccessHTTP)
	rt("POST /api/releases", "", a.releaseHTTP)
	rt("POST /api/tasks", "", a.releaseHTTP)
	rt("POST /api/tasks/{id}/schedule", "task.view", a.scheduleReleaseHTTP)
	rt("POST /api/tasks/{id}/sync-remote", "task.view", a.syncRemoteTaskHTTP)
	rt("GET /api/tasks", "task.view", a.listTasks)
	rt("GET /api/tasks/{id}", "task.view", a.taskDetailHTTP)
	rt("POST /api/tasks/{id}/resolve-remote", "task.resolve", a.resolveRemoteTaskHTTP)
	rt("POST /api/tasks/{id}/inspect", "task.view", a.inspectTask)
	rt("POST /api/tasks/{id}/rollback", "backup.restore", a.rollbackHTTP)
	rt("GET /api/servers/{id}/log-files", "container.view", a.logFiles)
	rt("GET /api/servers/{id}/logs", "container.view", a.logs)
	rt("GET /api/users", "system.users.view", a.listUsers)
	rt("POST /api/users", "system.users.manage", a.saveUser)
	rt("PUT /api/users/{id}", "system.users.manage", a.updateUser)
	rt("DELETE /api/users/{id}", "system.users.manage", a.deleteUser)
	m.HandleFunc("GET /", a.frontend)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "same-origin")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Cache-Control", "no-store")
		}
		if r.Method != "GET" && r.Method != "HEAD" {
			if r.Header.Get("X-AutoShip-Request") != "1" {
				fail(w, 403, "请求缺少来源校验标识")
				return
			}
			if origin := r.Header.Get("Origin"); origin != "" {
				u, e := url.Parse(origin)
				if e != nil || u.Host != r.Host {
					fail(w, 403, "不允许跨站操作")
					return
				}
			}
		}
		m.ServeHTTP(w, r)
	})
}

func (a *App) login(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Username       string `json:"username"`
		Password       string `json:"password"`
		Remember       bool   `json:"remember"`       // 在本设备保留三十天的登录凭证
		UseRemembered  bool   `json:"useRemembered"`  // 用户主动点击登录时使用设备凭证
		CaptchaID      string `json:"captchaId"`      // 内置图形验证码编号
		CaptchaCode    string `json:"captchaCode"`    // 内置图形验证码内容
		TurnstileToken string `json:"turnstileToken"` // Cloudflare Turnstile 验证令牌
	}
	if !decode(w, r, &in) {
		return
	}
	ip := a.clientIP(r)
	if a.loginAttempt(ip, in.Username) {
		fail(w, 429, "登录尝试过多，请 15 分钟后重试")
		return
	}
	if !in.UseRemembered {
		if err := a.verifyCaptcha(r, in.CaptchaID, in.CaptchaCode, in.TurnstileToken); err != nil {
			fail(w, 400, err.Error())
			return
		}
	}
	// 登录发证与管理员重置、删除互斥，保证撤销完成后不会补发旧凭证。
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	a.store.mu.Lock()
	var u User
	loginKey := strings.TrimSpace(in.Username)
	for _, x := range a.store.state.Users {
		if x.Username == loginKey || (x.Email != "" && strings.EqualFold(x.Email, loginKey)) {
			u = x
			break
		}
	}
	a.store.mu.Unlock()
	remembered, rememberedOK := a.rememberedAccount(r)
	useRemembered := in.UseRemembered && in.Password == "" && rememberedOK && remembered.User.ID == u.ID && remembered.PasswordMark == passwordMark(u.PasswordHash)
	if u.ID == "" || (!useRemembered && (in.UseRemembered || bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(in.Password)) != nil)) {
		fail(w, 401, "用户名或密码错误")
		return
	}
	if u.Disabled {
		fail(w, 403, "账号已被禁用，请联系管理员")
		return
	}
	if a.accountState(r.Context(), u.ID) != "active" {
		fail(w, 401, "账号不可用，请联系管理员")
		return
	}
	// 密码校验期间账号可能被修改；签发会话前再次核对，避免重置密码后旧登录请求复活。
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	current := false
	for _, account := range a.store.state.Users {
		if account.ID == u.ID && account.Username == u.Username && account.PasswordHash == u.PasswordHash {
			u = account
			current = true
			break
		}
	}
	if !current {
		fail(w, 401, "账号已改变，请重新登录")
		return
	}
	mark := passwordMark(u.PasswordHash)
	u.PasswordHash = ""
	token := newID() + newID()
	a.mu.Lock()
	now := a.sessionNow()
	ttl := sessionTTL
	if in.Remember || (isDesktopClientRequest(r) && strings.Contains(r.UserAgent(), "Windows")) {
		ttl = rememberedTTL
	}
	expires := now.Add(ttl)
	// 使用已记住的凭证不能延长原来的三十天边界，届满必须重新验证密码。
	if useRemembered && remembered.Expires.Before(expires) {
		expires = remembered.Expires
	}
	for k, s := range a.sessions {
		if !now.Before(s.Expires) {
			delete(a.sessions, k)
		}
	}
	// 如果当前请求已持有同一账号的会话 Cookie，重新登录视为覆盖本设备会话，不额外占名额。
	existingKey := ""
	if c, err := r.Cookie("autoship_session"); err == nil && c.Value != "" {
		k := sessionKey(c.Value)
		if prev, ok := a.sessions[k]; ok && prev.User.ID == u.ID && prev.Kind == "" {
			existingKey = k
		}
	}
	// 校验套餐设备上限：达到上限时拒绝新设备登录，提示登出闲置设备或升级会员。
	if a.shouldEnforceQuotaLocked(u.ID) {
		sub := a.effectiveEntitlementsLocked(u, now)
		if sub.MaxDevices > 0 {
			activeDevices := 0
			for k, s := range a.sessions {
				if s.User.ID == u.ID && s.Kind == "" && now.Before(s.Expires) && k != existingKey {
					activeDevices++
				}
			}
			if activeDevices >= sub.MaxDevices {
				a.mu.Unlock()
				writeJSON(w, 403, map[string]any{
					"error":      fmt.Sprintf("已达到当前套餐设备上限（%d/%d 台），请先在其他已登录设备的个人控制台中登出闲置设备，或升级会员套餐", activeDevices, sub.MaxDevices),
					"code":       "DEVICE_LIMIT_REACHED",
					"used":       activeDevices,
					"maxDevices": sub.MaxDevices,
					"plan":       sub.Plan,
				})
				return
			}
		}
	}
	if existingKey != "" {
		delete(a.sessions, existingKey)
	}
	deviceMeta := parseClientDeviceMeta(r, ip, now)
	a.sessions[sessionKey(token)] = session{User: u, Expires: expires, PasswordMark: mark, Device: deviceMeta}
	a.loginCookie(w, "autoship_session", token, expires)
	if in.Remember && !useRemembered {
		a.removeRememberedLocked(r)
		rememberToken := newID() + newID()
		a.sessions[sessionKey(rememberToken)] = session{User: u, Expires: now.Add(rememberedTTL), PasswordMark: mark, Kind: "remember"}
		a.loginCookie(w, "autoship_remember", rememberToken, now.Add(rememberedTTL))
	} else if !in.Remember {
		a.removeRememberedLocked(r)
		a.clearRememberCookie(w)
	}
	a.loginSucceeded(ip, in.Username)
	a.persistSessionsLocked("登录")
	a.mu.Unlock()
	a.recordDAU(r, u.ID)
	sub := a.effectiveSubscriptionLocked(u, now)
	writeJSON(w, 200, map[string]any{
		"id":                  u.ID,
		"username":            u.Username,
		"name":                u.Name,
		"email":               u.Email,
		"avatar":              u.Avatar,
		"plan":                sub.Plan,
		"role":                u.Role,
		"isSuper":             u.Role == "admin",
		"cloudMode":           isCloudMode(),
		"serverUpdateEnabled": serverUpdateEnabled,
	})
}
func (a *App) listServers(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	a.store.mu.RLock()
	defer a.store.mu.RUnlock()
	out := []Server{}
	for _, s := range a.store.state.Servers {
		// 只返回授权范围内的服务器，未授权服务器不出现在列表、统计或切换器中。
		if z.canServer("server.view", s.ID) {
			out = append(out, publicServer(s))
		}
	}
	writeJSON(w, 200, out)
}
func validHost(host string) bool {
	return host != "" && !strings.ContainsAny(host, " /\\\r\n\x00") && len(host) < 254
}
func (a *App) saveServer(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Server
		Credentials
		ReadOnly         *bool                `json:"readOnly"`
		Production       *bool                `json:"production"`
		JarConcurrency   *int                 `json:"jarConcurrency"`
		AllowedSiteRoots *[]string            `json:"allowedSiteRoots"`
		ManualSites      *[]ManualSiteBinding `json:"manualSites"`
	}
	if !decode(w, r, &in) {
		return
	}
	s := in.Server
	s.WorkspaceID = requestWorkspaceID(r)
	// 新增服务器需要“全部服务器”范围；修改已有服务器需要覆盖该服务器的授权。
	if z, e := a.authzFor(r, u.ID); e != nil || (s.ID == "" && !z.canAllResources("server", "server.manage")) || (s.ID != "" && !z.canServer("server.manage", s.ID)) {
		fail(w, 403, "当前账号没有该服务器的配置权限")
		return
	}
	if in.JarConcurrency != nil {
		s.JarConcurrency = *in.JarConcurrency
	}
	if s.JarConcurrency < 0 || s.JarConcurrency > 16 {
		fail(w, 400, "JAR 并发数应为 0（自动）或 1 至 16 的整数")
		return
	}
	s.Secret = ""
	s.Name = strings.TrimSpace(s.Name)
	if s.Name == "" || !validHost(s.Host) || s.Username == "" || s.Port < 1 || s.Port > 65535 || !strings.HasPrefix(s.Fingerprint, "SHA256:") {
		fail(w, 400, "请填写名称、SSH 地址、账号、端口并确认主机指纹")
		return
	}
	// 每个项目目录单独校验并去重，避免将多行文本误当作一个远端路径。
	dirs := []string{}
	for _, dir := range s.jarDirectories() {
		dir = strings.TrimSpace(dir)
		if !strings.HasPrefix(dir, "/") || strings.ContainsAny(dir, "\r\n\x00") {
			fail(w, 400, "每个 JAR 目录必须是绝对路径，且不能为空")
			return
		}
		dir = path.Clean(dir)
		duplicate := false
		for _, existing := range dirs {
			duplicate = duplicate || dir == existing
		}
		if !duplicate {
			dirs = append(dirs, dir)
		}
	}
	s.JarDirs = dirs
	if len(dirs) > 0 {
		s.JarDir = dirs[0]
	} else {
		s.JarDir = ""
	}
	if in.AllowedSiteRoots != nil {
		roots, err := normalizeAllowedSiteRoots(*in.AllowedSiteRoots)
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		s.AllowedSiteRoots = roots
	}
	if in.ManualSites != nil {
		manual, err := normalizeManualSites(*in.ManualSites)
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		s.ManualSites = manual
	}
	s.BackupDir = strings.TrimSpace(s.BackupDir)
	if s.BackupDir != "" && (!strings.HasPrefix(s.BackupDir, "/") || strings.ContainsAny(s.BackupDir, "\r\n\x00")) {
		fail(w, 400, "服务器目录必须是绝对路径")
		return
	}
	s.ReadOnly = true
	if in.ReadOnly != nil {
		s.ReadOnly = *in.ReadOnly
	}
	// 旧客户端未提交生产标记时，更新已有配置必须保留原标记。
	if in.Production != nil {
		s.Production = *in.Production
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	if a.backupBusy[s.ID] {
		fail(w, 409, "备份维护进行中，暂不能修改服务器配置")
		return
	}
	index := -1
	for i, x := range a.store.state.Servers {
		if x.ID == s.ID {
			index = i
			s.Secret = x.Secret
			if in.JarConcurrency == nil {
				s.JarConcurrency = x.JarConcurrency
			}
			if in.Production == nil {
				s.Production = x.Production
			}
			if in.AllowedSiteRoots == nil {
				s.AllowedSiteRoots = append([]string(nil), x.AllowedSiteRoots...)
			}
			if in.ManualSites == nil {
				s.ManualSites = append([]ManualSiteBinding(nil), x.ManualSites...)
			}
			break
		}
	}
	if s.ID != "" && index < 0 {
		fail(w, 404, "服务器不存在")
		return
	}
	// 新增服务器时校验当前账号套餐的服务器数量上限
	if s.ID == "" && a.shouldEnforceQuotaLocked(u.ID) {
		if isCloudMode() {
			if ws, ok := r.Context().Value(workspaceContextKey{}).(Workspace); ok && ws.Type == "org" {
				for _, owner := range a.store.state.Users {
					if owner.ID == ws.OwnerUserID {
						u = owner
						break
					}
				}
			}
		}
		sub := a.effectiveEntitlementsLocked(u, a.now())
		usedServers := 0
		for _, existing := range a.store.state.Servers {
			if resourceBelongsToWorkspace(existing.WorkspaceID, s.WorkspaceID) {
				usedServers++
			}
		}
		if sub.MaxServers > 0 && usedServers >= sub.MaxServers {
			writeJSON(w, 403, map[string]any{
				"error":      fmt.Sprintf("已达到当前套餐服务器上限（%d/%d 台），请升级会员套餐以添加更多服务器", usedServers, sub.MaxServers),
				"code":       "SERVER_LIMIT_REACHED",
				"used":       usedServers,
				"maxServers": sub.MaxServers,
				"plan":       sub.Plan,
			})
			return
		}
	}
	for _, t := range a.store.state.Tasks {
		if t.ServerID == s.ID && activeStatus(t.Status) {
			fail(w, 409, "存在未结束任务，暂不能修改服务器配置")
			return
		}
	}
	if in.Password != "" || in.PrivateKey != "" {
		secret, err := a.store.encrypt(in.Credentials)
		if err != nil {
			fail(w, 500, "凭据加密失败")
			return
		}
		s.Secret = secret
	}
	if s.Secret == "" {
		fail(w, 400, "首次配置必须提供 SSH 密码或私钥")
		return
	}
	previousServers := append([]Server(nil), a.store.state.Servers...)
	if index < 0 {
		s.ID = newID()
		a.store.state.Servers = append(a.store.state.Servers, s)
	} else {
		a.store.state.Servers[index] = s
	}
	// 配置变更后同时清除旧快照，避免展示原主机或原目录的资源。
	previousDiscovery, hadDiscovery := a.store.state.Discoveries[s.ID]
	delete(a.store.state.Discoveries, s.ID)
	if err := a.store.saveLocked(); err != nil {
		a.store.state.Servers = previousServers
		if hadDiscovery {
			a.store.state.Discoveries[s.ID] = previousDiscovery
		}
		fail(w, 500, "服务器配置保存失败")
		return
	}
	writeJSON(w, 200, publicServer(s))
}
func (a *App) probe(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	var in struct {
		Host string `json:"host"`
		Port int    `json:"port"`
	}
	if !decode(w, r, &in) {
		return
	}
	if !validHost(in.Host) || in.Port < 1 || in.Port > 65535 {
		fail(w, 400, "SSH 地址或端口无效")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	fp, err := transport.Probe(ctx, in.Host, in.Port)
	if err != nil {
		fail(w, 400, "无法获取 SSH 主机指纹，请检查网络和端口")
		return
	}
	writeJSON(w, 200, map[string]string{"fingerprint": fp})
}

// testServerConnection 仅校验已保存的网络、主机指纹和 SSH 认证，不执行远程命令。
func (a *App) testServerConnection(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	s, err := a.store.server(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	started := time.Now()
	c, _, err := a.connect(ctx, s)
	if err != nil {
		if writeLocalCredentialsErrorIfNeeded(w, err) {
			return
		}
		message := "SSH 连接失败，请检查网络、端口、账号凭据和主机指纹"
		if strings.Contains(err.Error(), "指纹") {
			message = "SSH 主机指纹校验失败，请核对服务器身份后更新配置"
		} else if strings.Contains(err.Error(), "unable to authenticate") {
			message = "SSH 认证失败，请检查用户名、密码或私钥"
		}
		fail(w, 502, message)
		return
	}
	defer c.Close()
	writeJSON(w, 200, map[string]int64{"elapsedMs": time.Since(started).Milliseconds()})
}

func (a *App) discoverHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	s, err := a.store.server(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	d, err := a.discover(ctx, s)
	if err != nil {
		writeConnectError(w, 400, err)
		return
	}
	if err := a.store.saveDiscovery(s, d); err != nil {
		fail(w, 500, "资源快照保存失败或服务器配置已改变，请重新发现")
		return
	}
	writeJSON(w, 200, d)
}
func (a *App) cachedDiscoveryHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	if _, err := a.store.server(r.PathValue("id")); err != nil {
		fail(w, 404, err.Error())
		return
	}
	a.store.mu.RLock()
	defer a.store.mu.RUnlock()
	d, ok := a.store.state.Discoveries[r.PathValue("id")]
	if !ok {
		writeJSON(w, 200, nil)
		return
	}
	// 备注独立维护，读取快照时使用最新备注，不沿用发现时的旧值。
	d.Sites = append([]Site{}, d.Sites...)
	for i := range d.Sites {
		d.Sites[i].Note = a.store.state.SiteNotes[r.PathValue("id")][d.Sites[i].ID]
	}
	writeJSON(w, 200, d)
}
func (a *App) saveSiteNote(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	s, err := a.store.server(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	var in struct {
		SiteID string `json:"siteId"`
		Note   string `json:"note"`
	}
	if !decode(w, r, &in) {
		return
	}
	in.Note = strings.TrimSpace(in.Note)
	if strings.TrimSpace(in.SiteID) == "" || len(in.SiteID) > 256 || strings.ContainsAny(in.SiteID, "\x00\r\n") || utf8.RuneCountInString(in.Note) > 200 {
		fail(w, 400, "网站编号无效或备注超过 200 个字")
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	// 备注只存储在本工具中，允许给只读服务器标注，不执行任何远端操作。
	if a.store.state.SiteNotes == nil {
		a.store.state.SiteNotes = map[string]map[string]string{}
	}
	previous := a.store.state.SiteNotes[s.ID]
	updated := map[string]string{}
	for k, v := range previous {
		updated[k] = v
	}
	if in.Note == "" {
		delete(updated, in.SiteID)
	} else {
		updated[in.SiteID] = in.Note
	}
	a.store.state.SiteNotes[s.ID] = updated
	if err := a.store.saveLocked(); err != nil {
		a.store.state.SiteNotes[s.ID] = previous
		fail(w, 500, "网站备注保存失败")
		return
	}
	writeJSON(w, 200, in)
}
func (a *App) listArtifacts(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	a.store.mu.RLock()
	out := []Artifact{}
	for _, item := range a.store.state.Artifacts {
		if resourceBelongsToWorkspace(item.WorkspaceID, requestWorkspaceID(r)) {
			out = append(out, item)
		}
	}
	for i := range out {
		out[i].ProtectedReason = a.artifactProtectedLocked(out[i].ID)
	}
	a.store.mu.RUnlock()
	for i := range out {
		if out[i].Kind == "jar" && out[i].UploadDirs == nil {
			out[i].UploadDirs = jarUploadDirs(filepath.Join(a.store.dir, "uploads", out[i].ID))
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Created.After(out[j].Created) })
	writeJSON(w, 200, out)
}
func uploadSizeLimit() int64 {
	limit := int64(2 << 30)
	if v, e := strconv.ParseInt(os.Getenv("AUTOSHIP_MAX_UPLOAD_MB"), 10, 64); e == nil && v > 0 && v <= 8192 {
		limit = v << 20
	}
	return limit
}

func (a *App) upload(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	if isCloudMode() && !a.isLocalMode() {
		fail(w, 403, "官方云端服务不中转大文件，请在云舵桌面端使用本机直连发布")
		return
	}
	limit := uploadSizeLimit()
	r.Body = http.MaxBytesReader(w, r.Body, limit+(1<<20))
	reader, err := r.MultipartReader()
	if err != nil {
		fail(w, 400, "请上传 ZIP 或 JAR 文件")
		return
	}
	part, err := reader.NextPart()
	if err != nil || part.FormName() != "file" {
		fail(w, 400, "缺少上传文件")
		return
	}
	defer part.Close()
	name := filepath.Base(strings.ReplaceAll(part.FileName(), "\\", "/"))
	kind := ""
	switch strings.ToLower(filepath.Ext(name)) {
	case ".zip":
		kind = "site"
	case ".jar":
		kind = "jar"
	}
	if kind == "" {
		fail(w, 400, "仅支持 .zip 和 .jar")
		return
	}
	artifact := Artifact{WorkspaceID: requestWorkspaceID(r), ID: newID(), Name: name, Kind: kind, Created: time.Now()}
	filename := filepath.Join(a.store.dir, "uploads", artifact.ID)
	f, err := os.OpenFile(filename, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		fail(w, 500, "无法创建暂存文件")
		return
	}
	keep := false
	defer func() {
		if !keep {
			os.Remove(filename)
		}
	}()
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, hash), io.LimitReader(part, limit+1))
	closeErr := f.Close()
	if err != nil || closeErr != nil || n > limit {
		fail(w, 400, "上传失败或文件超过大小限制")
		return
	}
	artifact.Size = n
	artifact.SHA256 = hex.EncodeToString(hash.Sum(nil))
	artifact.Root, artifact.Expanded, err = inspectArchive(filename, kind)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	if kind == "jar" {
		artifact.UploadDirs = jarUploadDirs(filename)
	}
	a.store.mu.Lock()
	// 上传完成时间决定保留顺序，避免并发慢上传的包刚返回就被当作旧包清理。
	artifact.Created = time.Now()
	a.store.state.Artifacts = append(a.store.state.Artifacts, artifact)
	err = a.store.saveLocked()
	if err != nil {
		a.store.state.Artifacts = a.store.state.Artifacts[:len(a.store.state.Artifacts)-1]
	}
	a.store.mu.Unlock()
	if err != nil {
		fail(w, 500, "上传记录保存失败")
		return
	}
	keep = true
	// 自动清理失败不否定已经成功持久保存的上传；错误由策略接口展示并由后台重试。
	_, _ = a.cleanupArtifacts(true, artifact.ID)
	writeJSON(w, 201, artifact)
}
func (a *App) releaseHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		ScheduledFor        *time.Time            `json:"scheduledFor"`
		ServerID            string                `json:"serverId"`
		Kind                string                `json:"kind"`
		Target              string                `json:"target"`
		ArtifactID          string                `json:"artifactId"`
		SharedConfirmed     bool                  `json:"sharedConfirmed"`
		ExpectedRealPath    string                `json:"expectedRealPath"`
		ExpectedShared      []string              `json:"expectedShared"`
		ExpectedContainerID string                `json:"expectedContainerId"`
		ReuseTaskID         string                `json:"reuseTaskId"`
		UploadDir           string                `json:"uploadDir"`
		ExternalUpload      bool                  `json:"externalUpload"`
		Database            *releaseDatabaseInput `json:"database"`
	}
	if !decodeLimit(w, r, &in, 3*releaseScriptLimit) {
		return
	}
	if err := validateReleaseTime(in.ScheduledFor); err != nil {
		fail(w, 400, err.Error())
		return
	}
	perm := map[string]string{"site": "site.release", "jar": "container.release"}[in.Kind]
	if perm == "" || !a.canServerReq(r, u, perm, in.ServerID) {
		fail(w, 403, "当前账号没有该服务器的发布权限")
		return
	}
	s, err := a.store.server(in.ServerID)
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	if s.ReadOnly {
		fail(w, 403, "服务器处于只读模式，请由管理员明确启用发布")
		return
	}
	a.store.mu.RLock()
	var artifact Artifact
	for _, x := range a.store.state.Artifacts {
		if x.ID == in.ArtifactID && resourceBelongsToWorkspace(x.WorkspaceID, requestWorkspaceID(r)) {
			artifact = x
			break
		}
	}
	a.store.mu.RUnlock()
	if artifact.Kind == "jar" && artifact.UploadDirs == nil {
		artifact.UploadDirs = jarUploadDirs(filepath.Join(a.store.dir, "uploads", artifact.ID))
	}
	if artifact.ID == "" || artifact.Kind != in.Kind {
		if isCloudMode() && artifact.ID == "" {
			fail(w, 404, "安装包不存在或无权访问")
			return
		}
		fail(w, 400, "安装包不存在或类型不匹配")
		return
	}
	if in.Kind == "jar" && in.ScheduledFor == nil {
		if err = a.checkJarTargetBusy(s.ID, in.Target); err != nil {
			fail(w, 409, err.Error())
			return
		}
	}
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	d, err := a.discover(ctx, s)
	if err != nil {
		writeConnectError(w, 400, err)
		return
	}
	var site *Site
	var container *Container
	targetName := ""
	if in.Kind == "site" {
		for _, x := range d.Sites {
			if x.ID == in.Target {
				site = &x
				targetName = x.Name
				break
			}
		}
		if site == nil || !site.Valid || (site.TrustStatus != "" && site.TrustStatus != "trusted") {
			if site != nil && site.TrustStatus == "unverified" {
				fail(w, 403, "该站点目录尚未加入白名单，请由管理员信任目录后再发布")
				return
			}
			if site != nil && site.TrustStatus == "blocked" {
				fail(w, 403, "该站点目录位于系统禁区或超出允许范围，禁止发布")
				return
			}
			fail(w, 400, "网站不存在或目录无效")
			return
		}
		if err = validateSiteScope(*site, in.ExpectedRealPath, in.ExpectedShared); err != nil {
			fail(w, 409, err.Error())
			return
		}
		if len(site.Shared) > 1 && !in.SharedConfirmed {
			fail(w, 409, "该真实目录被多个网站共用，请确认全部受影响网站")
			return
		}
	}
	if in.Kind == "jar" {
		for _, x := range d.Containers {
			if x.Name == in.Target {
				container = &x
				targetName = x.Name
				break
			}
		}
		if container == nil || !container.Deployable || container.State != "running" {
			fail(w, 400, "容器未运行或缺少可识别的部署资料")
			return
		}
		if container.ID != in.ExpectedContainerID {
			fail(w, 409, "容器已变化，请重新发现并确认发布目标")
			return
		}
	}
	if in.Kind == "jar" {
		in.UploadDir = strings.TrimSpace(in.UploadDir)
		if len(artifact.UploadDirs) > 0 && in.UploadDir == "" && !in.ExternalUpload {
			fail(w, 400, "请核对并填写 JAR 的运行时上传目录")
			return
		}
		if in.UploadDir != "" && !safeDirectory(in.UploadDir) {
			fail(w, 400, "上传目录必须是安全的绝对路径")
			return
		}
	}
	if site == nil && container == nil {
		fail(w, 400, "发布类型无效")
		return
	}
	if s.BackupDir == "" && len(d.Backups) == 0 {
		fail(w, 400, "没有可用备份目录")
		return
	}
	t := Task{ID: newID(), WorkspaceID: s.WorkspaceID, ServerID: s.ID, ServerName: s.Name, Kind: in.Kind, Target: in.Target, TargetName: targetName, ArtifactID: artifact.ID, ReuseTaskID: in.ReuseTaskID, Status: "queued", Actor: u.Username, ActorID: u.ID, Created: time.Now(), Events: []Event{{At: time.Now(), Message: "已进入服务器发布队列，按提交顺序执行；关闭浏览器不影响排队"}}}
	if container != nil {
		a.store.mu.RLock()
		t.DirectoryMounts = append([]DirectoryMount(nil), a.store.state.ServiceMounts[s.ID][container.Name]...)
		a.store.mu.RUnlock()
		t.UploadDir = in.UploadDir
		t.JarPath = container.JarPath
		t.Events[0].Message = "JAR 发布已受理，按服务器并发额度执行；关闭浏览器不影响发布"
	}
	if in.ReuseTaskID != "" {
		if in.Kind != "jar" {
			fail(w, 400, "仅 JAR 发布支持复用远端包")
			return
		}
		if err = a.validateJarReuse(s.ID, in.Target, artifact.ID, in.ReuseTaskID); err != nil {
			fail(w, 409, err.Error())
			return
		}
	}
	if in.Database != nil {
		rd, script, rollback, err := a.prepareReleaseDatabase(r.Context(), u, in.Database)
		if err != nil {
			failError(w, err, 400)
			return
		}
		t.Database = rd
		t.Events = append(t.Events, Event{At: time.Now(), Message: fmt.Sprintf("附带数据库变更：%s · %s，%d 条语句，%s执行，备份 %d 张表", rd.ConnectionName, rd.Schema, rd.Statements, map[string]string{"before": "应用切换前", "after": "发布验证通过后"}[rd.Phase], len(rd.Tables))})
		if err = a.store.writeReleaseScripts(t.ID, script, rollback); err != nil {
			a.store.removeReleaseScripts(t.ID)
			fail(w, 500, "保存数据库变更脚本失败")
			return
		}
	}
	if err = a.store.saveDiscovery(s, d); err != nil {
		a.store.removeReleaseScripts(t.ID)
		fail(w, 409, "服务器资源快照保存失败，请刷新后重试")
		return
	}
	if a.shouldUseRemoteSchedule(in.Kind, in.ScheduledFor, in.Database != nil) {
		if err = a.stageRemoteScheduledRelease(r.Context(), s, &t, artifact, d, site, container, *in.ScheduledFor); err != nil {
			fail(w, 502, err.Error())
			return
		}
		if err = a.reserveReleaseTasks([]Task{t}); err != nil {
			a.cancelStagedRemoteBestEffort(s, t.ReleasePlan.RemoteDir, t.ID)
			fail(w, 409, err.Error())
			return
		}
		writeJSON(w, 202, cloneTaskResponse(t))
		return
	}
	planRelease(&t, in.ScheduledFor, s, site, container, nil)
	if err = a.reserveReleaseTasks([]Task{t}); err != nil {
		if t.Database != nil {
			a.store.removeReleaseScripts(t.ID)
		}
		fail(w, 409, err.Error())
		return
	}
	if t.Status != "scheduled" {
		go a.runQueuedRelease(s, t, artifact, site, container, u.ID)
	}
	writeJSON(w, 202, cloneTaskResponse(t))
}
func (a *App) listTasks(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	summary := r.URL.Query().Get("summary") == "1"
	logPaths := map[string]string{}
	actorNames := map[string]string{}
	siteNotes := map[string]string{}
	out, err := func() ([]Task, error) {
		a.store.mu.RLock()
		defer a.store.mu.RUnlock()
		for _, account := range a.store.state.Users {
			actorNames[account.ID] = userDisplay(account)
		}
		// 发布记录仅包含授权服务器的任务。
		out := []Task{}
		for _, t := range a.store.state.Tasks {
			if t.Kind != "database" && z.canServer("task.view", t.ServerID) {
				t.Status = releaseStatus(t)
				if summary {
					t.Events = nil
					if t.LogSummary != nil {
						t.Events = t.LogSummary.Preview
						if t.Started == nil {
							t.Started = t.LogSummary.Started
						}
					}
				} else if a.store.unloadedEvents[t.ID] {
					logPaths[t.ID] = a.store.taskEventPath(t.ID)
				}
				siteNotes[t.ID] = a.store.state.SiteNotes[t.ServerID][t.Target]
				out = append(out, cloneTaskResponse(t))
			}
		}
		return out, nil
	}()
	if err != nil {
		fail(w, 500, "读取历史任务日志失败")
		return
	}
	positions := map[string]int{}
	blocked := map[string]bool{}
	exclusive := map[string]bool{}
	interruptedByServer := map[string][]Task{}
	for _, task := range out {
		if task.Status == "interrupted" {
			blocked[task.ServerID] = true
			if !parallelReleaseTask(task) {
				exclusive[task.ServerID] = true
			} else {
				interruptedByServer[task.ServerID] = append(interruptedByServer[task.ServerID], task)
			}
		}
	}
	// 状态切片按受理顺序保存，先计算队列位置，再按页面需要倒序展示。
	a.store.mu.Lock()
	siteSnapshots := map[string][]Site{}
	for serverID, d := range a.store.state.Discoveries {
		siteSnapshots[serverID] = append([]Site(nil), d.Sites...)
	}
	a.store.mu.Unlock()
	for i := range out {
		if out[i].Status == "queued" && isReleaseTask(out[i]) {
			positions[out[i].ServerID]++
			out[i].QueuePosition = positions[out[i].ServerID]
			out[i].QueueBlocked = blocked[out[i].ServerID]
			if parallelReleaseTask(out[i]) {
				isBlocked := exclusive[out[i].ServerID]
				if !isBlocked {
					sites := siteSnapshots[out[i].ServerID]
					for _, interrupted := range interruptedByServer[out[i].ServerID] {
						if sameParallelTarget(out[i], interrupted, sites) {
							isBlocked = true
							break
						}
					}
				}
				out[i].QueueBlocked = isBlocked
			}
		}
	}
	// 只补充响应副本：历史网站任务与其恢复记录使用当前备注，保留原目标名称快照。
	tasksByID := make(map[string]Task, len(out))
	for _, task := range out {
		tasksByID[task.ID] = task
	}
	for i := range out {
		task := &out[i]
		fallback := task.ActorName
		if fallback == "" {
			fallback = task.Actor
		}
		task.ActorName = fallback
		if name, exists := actorNames[task.ActorID]; exists {
			task.ActorName = name
		}
		task.SiteNote = ""
		isSite := task.Kind == "site"
		if task.Kind == "rollback" {
			original, exists := tasksByID[task.OriginalTask]
			isSite = exists && original.Kind == "site" && original.ServerID == task.ServerID && original.Target == task.Target
		}
		if isSite {
			task.SiteNote = siteNotes[task.ID]
		}
	}
	for i := range out {
		if logPath := logPaths[out[i].ID]; logPath != "" {
			events, _, readErr := readTaskEvents(logPath)
			if readErr != nil {
				fail(w, 500, "读取历史任务日志失败")
				return
			}
			out[i].Events = events
			out[i].Status = releaseStatus(out[i])
		}
	}
	writeTaskList(w, r, out)
}
// isDesktopClientRequest 判断请求是否来自现行桌面客户端（本地 WebView/回环网关无法运行绑定公网域名的 Turnstile）。
func isDesktopClientRequest(r *http.Request) bool {
	if r == nil {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(r.URL.Query().Get("client")), "desktop") {
		return true
	}
	return strings.EqualFold(strings.TrimSpace(r.Header.Get("X-OpsDeck-Client")), "desktop")
}

// workspaceIndexHTML 缓存注入私有部署标记后的 index.html，文件变更时自动失效。
func (a *App) workspaceIndexHTML() ([]byte, error) {
	indexPath := filepath.Join(a.webDir, "index.html")
	info, err := os.Stat(indexPath)
	if err != nil {
		return nil, err
	}
	a.indexCacheMu.RLock()
	if len(a.indexCacheBytes) > 0 && info.ModTime().Equal(a.indexCacheMod) && info.Size() == a.indexCacheSize {
		cached := a.indexCacheBytes
		a.indexCacheMu.RUnlock()
		return cached, nil
	}
	a.indexCacheMu.RUnlock()
	raw, err := os.ReadFile(indexPath)
	if err != nil {
		return nil, err
	}
	injected := []byte(strings.Replace(string(raw), "<head>", "<head><meta name=\"opsdeck-workspace-only\" content=\"true\">", 1))
	a.indexCacheMu.Lock()
	a.indexCacheMod = info.ModTime()
	a.indexCacheSize = info.Size()
	a.indexCacheBytes = injected
	a.indexCacheMu.Unlock()
	return injected, nil
}
func (a *App) frontend(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/api/") {
		fail(w, 404, "接口不存在")
		return
	}
	workspaceOnly := os.Getenv("AUTOSHIP_WORKSPACE_ONLY") == "true"
	filename := filepath.Join(a.webDir, filepath.FromSlash(r.URL.Path))
	rel, err := filepath.Rel(a.webDir, filename)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		fail(w, 400, "文件路径无效")
		return
	}
	if strings.HasPrefix(r.URL.Path, "/live2d/") {
		live2dRoot := a.live2dRootDir()
		live2dRel := strings.TrimPrefix(r.URL.Path, "/live2d/")
		live2dFile := filepath.Join(live2dRoot, filepath.FromSlash(live2dRel))
		if checkRel, relErr := filepath.Rel(live2dRoot, live2dFile); relErr == nil && checkRel != ".." && !strings.HasPrefix(checkRel, ".."+string(filepath.Separator)) {
			if info, e := os.Stat(live2dFile); e == nil && !info.IsDir() {
				if live2dRel == "models.json" {
					w.Header().Set("Cache-Control", "no-cache")
				} else {
					w.Header().Set("Cache-Control", "public, max-age=2592000, immutable")
				}
				http.ServeFile(w, r, live2dFile)
				return
			}
		}
		if live2dRel == "models.json" {
			if info, e := os.Stat(filename); e != nil || info.IsDir() {
				w.Header().Set("Cache-Control", "no-store")
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				_, _ = w.Write([]byte("[]"))
				return
			}
		}
	}
	if info, e := os.Stat(filename); e == nil && !info.IsDir() && !(workspaceOnly && rel == "index.html") {
		if strings.Contains(r.URL.Path, "/assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else if strings.HasPrefix(r.URL.Path, "/live2d/") {
			w.Header().Set("Cache-Control", "public, max-age=2592000, immutable")
		} else {
			ext := strings.ToLower(filepath.Ext(filename))
			if ext == ".svg" || ext == ".png" || ext == ".jpg" || ext == ".jpeg" || ext == ".webp" || ext == ".ico" {
				w.Header().Set("Cache-Control", "public, max-age=86400")
			}
		}
		http.ServeFile(w, r, filename)
		return
	}
	// 私有部署直接返回带工作台标识的页面并保留原地址与查询参数。
	if workspaceOnly {
		html, err := a.workspaceIndexHTML()
		if err != nil {
			fail(w, http.StatusServiceUnavailable, "工作台页面暂不可用")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(html)
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeFile(w, r, filepath.Join(a.webDir, "index.html"))
}

func (a *App) live2dRootDir() string {
	if dir := strings.TrimSpace(os.Getenv("AUTOSHIP_LIVE2D_DIR")); dir != "" {
		return dir
	}
	return filepath.Join(filepath.Dir(a.webDir), "live2d")
}
