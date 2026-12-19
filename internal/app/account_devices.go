// 作者：Lethe；创建日期：2026-12-18。
// 个人控制台设备会话管理与服务器配额清单接口。
package app

import (
	"encoding/base64"
	"net/http"
	"sort"
	"strings"
	"time"
)

const maxAvatarDecodedBytes = 256 * 1024 // 压缩后头像解码体积上限 256KB

// shouldEnforceQuotaLocked 判断当前是否应对指定用户执行套餐设备/服务器上限拦截。
// 云端 SaaS 模式、已显式建立订阅记录的账号、或已激活本机/离线 License 的实例启用配额约束。
func (a *App) shouldEnforceQuotaLocked(userID string) bool {
	return a.shouldEnforceEntitlementLocked(userID)
}

// sessionDeviceMeta 描述单个登录会话对应的终端设备信息。
type sessionDeviceMeta struct {
	DeviceName string    `json:"deviceName,omitempty"`
	ClientType string    `json:"clientType,omitempty"` // desktop / web
	Platform   string    `json:"platform,omitempty"`   // Windows / macOS / Linux / iOS / Android / Browser
	Arch       string    `json:"arch,omitempty"`       // x64 / arm64
	AppVersion string    `json:"appVersion,omitempty"`
	IP         string    `json:"ip,omitempty"`
	LastActive time.Time `json:"lastActive,omitempty"`
}

// parseClientDeviceMeta 根据请求头与 User-Agent 识别当前登录设备信息。
func parseClientDeviceMeta(r *http.Request, ip string, now time.Time) sessionDeviceMeta {
	ua := r.UserAgent()
	uaLower := strings.ToLower(ua)
	meta := sessionDeviceMeta{
		ClientType: "web",
		Platform:   "Web",
		IP:         ip,
		LastActive: now,
	}

	if strings.Contains(ua, "OpsDeckDesktop/") || strings.EqualFold(r.Header.Get("X-OpsDeck-Client"), "desktop") {
		meta.ClientType = "desktop"
		if idx := strings.Index(ua, "OpsDeckDesktop/"); idx >= 0 {
			rest := ua[idx+len("OpsDeckDesktop/"):]
			if sp := strings.IndexAny(rest, " ();"); sp >= 0 {
				rest = rest[:sp]
			}
			meta.AppVersion = strings.TrimSpace(rest)
		}
	}
	if v := strings.TrimSpace(r.Header.Get("X-OpsDeck-Version")); v != "" {
		meta.AppVersion = v
	}

	// 识别操作系统
	switch {
	case strings.Contains(uaLower, "windows"):
		meta.Platform = "Windows"
	case strings.Contains(uaLower, "iphone") || strings.Contains(uaLower, "ipad"):
		meta.Platform = "iOS"
	case strings.Contains(uaLower, "android"):
		meta.Platform = "Android"
	case strings.Contains(uaLower, "mac os x") || strings.Contains(uaLower, "macintosh") || strings.Contains(uaLower, "macos"):
		meta.Platform = "macOS"
	case strings.Contains(uaLower, "linux"):
		meta.Platform = "Linux"
	}

	// 识别架构
	switch {
	case strings.Contains(uaLower, "arm64") || strings.Contains(uaLower, "aarch64"):
		meta.Arch = "arm64"
	case strings.Contains(uaLower, "x86_64") || strings.Contains(uaLower, "win64") || strings.Contains(uaLower, "x64") || strings.Contains(uaLower, "wow64"):
		meta.Arch = "x64"
	}

	// 识别浏览器（Web 端用于生成可读设备名）
	browser := ""
	switch {
	case strings.Contains(uaLower, "edg/"):
		browser = "Edge"
	case strings.Contains(uaLower, "chrome/") && !strings.Contains(uaLower, "edg/"):
		browser = "Chrome"
	case strings.Contains(uaLower, "firefox/"):
		browser = "Firefox"
	case strings.Contains(uaLower, "safari/") && !strings.Contains(uaLower, "chrome/"):
		browser = "Safari"
	}

	if customName := strings.TrimSpace(r.Header.Get("X-OpsDeck-Device-Name")); customName != "" && len(customName) <= 64 {
		meta.DeviceName = customName
	} else if meta.ClientType == "desktop" {
		meta.DeviceName = meta.Platform + " Desktop"
	} else if browser != "" {
		meta.DeviceName = meta.Platform + " · " + browser
	} else {
		meta.DeviceName = meta.Platform + " Browser"
	}

	return meta
}

type accountDeviceItem struct {
	ID         string    `json:"id"`
	DeviceName string    `json:"deviceName"`
	ClientType string    `json:"clientType"`
	Platform   string    `json:"platform"`
	Arch       string    `json:"arch,omitempty"`
	AppVersion string    `json:"appVersion,omitempty"`
	IP         string    `json:"ip,omitempty"`
	LastActive time.Time `json:"lastActive"`
	ExpiresAt  time.Time `json:"expiresAt"`
	Current    bool      `json:"current"`
}

// accountDevicesHTTP 返回当前登录账号的活跃设备列表与套餐设备上限。
func (a *App) accountDevicesHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	currentKey := ""
	if c, err := r.Cookie("autoship_session"); err == nil {
		currentKey = sessionKey(c.Value)
	}
	now := a.sessionNow()

	a.store.mu.RLock()
	sub := a.effectiveEntitlementsLocked(u, now)
	a.store.mu.RUnlock()

	a.mu.Lock()
	devices := []accountDeviceItem{}
	for key, s := range a.sessions {
		if s.User.ID != u.ID || s.Kind != "" || !now.Before(s.Expires) {
			continue
		}
		meta := s.Device
		if meta.DeviceName == "" {
			if meta.ClientType == "desktop" {
				meta.DeviceName = "OpsDeck Desktop"
			} else {
				meta.DeviceName = "Web Browser"
			}
		}
		if meta.ClientType == "" {
			meta.ClientType = "web"
		}
		if meta.Platform == "" {
			meta.Platform = "Web"
		}
		lastActive := meta.LastActive
		if lastActive.IsZero() {
			lastActive = now
		}
		devices = append(devices, accountDeviceItem{
			ID:         key[:16],
			DeviceName: meta.DeviceName,
			ClientType: meta.ClientType,
			Platform:   meta.Platform,
			Arch:       meta.Arch,
			AppVersion: meta.AppVersion,
			IP:         meta.IP,
			LastActive: lastActive,
			ExpiresAt:  s.Expires,
			Current:    key == currentKey,
		})
	}
	a.mu.Unlock()

	sort.Slice(devices, func(i, j int) bool {
		if devices[i].Current != devices[j].Current {
			return devices[i].Current
		}
		return devices[i].LastActive.After(devices[j].LastActive)
	})

	writeJSON(w, 200, map[string]any{
		"devices":        devices,
		"used":           len(devices),
		"maxDevices":     sub.MaxDevices,
		"baseMaxDevices": sub.BaseMaxDevices, "bonusDevices": sub.BonusDevices,
	})
}

// accountDeviceLogoutHTTP 登出当前账号指定的某台活跃设备会话。
func (a *App) accountDeviceLogoutHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	targetPrefix := strings.TrimSpace(r.PathValue("id"))
	if len(targetPrefix) < 8 {
		fail(w, 400, "设备会话编号无效")
		return
	}
	currentKey := ""
	if c, err := r.Cookie("autoship_session"); err == nil {
		currentKey = sessionKey(c.Value)
	}

	removed := false
	removedCurrent := false
	a.mu.Lock()
	for key, s := range a.sessions {
		if s.User.ID == u.ID && s.Kind == "" && strings.HasPrefix(key, targetPrefix) {
			delete(a.sessions, key)
			removed = true
			if key == currentKey {
				removedCurrent = true
			}
			break
		}
	}
	if removed {
		a.persistSessionsLocked("远程登出设备")
	}
	a.mu.Unlock()

	if !removed {
		fail(w, 404, "未找到对应的活跃设备会话")
		return
	}
	if removedCurrent {
		http.SetCookie(w, &http.Cookie{Name: "autoship_session", Path: "/", HttpOnly: true, Secure: a.secure, SameSite: http.SameSiteStrictMode, MaxAge: -1})
	}
	writeJSON(w, 200, map[string]any{"ok": true, "loggedOutCurrent": removedCurrent})
}

type accountServerItem struct {
	WorkspaceID    string `json:"workspaceId"`
	ID             string `json:"id"`
	Name           string `json:"name"`
	Host           string `json:"host"`
	Port           int    `json:"port"`
	Username       string `json:"username"`
	Production     bool   `json:"production"`
	ReadOnly       bool   `json:"readOnly"`
	HasCredentials bool   `json:"hasCredentials"`
}

// accountServersHTTP 返回当前账号可见的服务器列表及套餐服务器上限。
func (a *App) accountServersHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	now := a.sessionNow()
	ws, _, err := a.resolveRequestWorkspace(r, u)
	if err != nil {
		failErr(w, err)
		return
	}
	a.store.mu.RLock()
	if isCloudMode() && ws.Type == "org" {
		for _, owner := range a.store.state.Users {
			if owner.ID == ws.OwnerUserID {
				u = owner
				break
			}
		}
	}
	sub := a.effectiveEntitlementsLocked(u, now)
	list := make([]accountServerItem, 0, len(a.store.state.Servers))
	for _, s := range a.store.state.Servers {
		if !z.canServer("server.view", s.ID) {
			continue
		}
		list = append(list, accountServerItem{
			WorkspaceID:    s.WorkspaceID,
			ID:             s.ID,
			Name:           s.Name,
			Host:           s.Host,
			Port:           s.Port,
			Username:       s.Username,
			Production:     s.Production,
			ReadOnly:       s.ReadOnly,
			HasCredentials: s.Secret != "" || s.HasCredentials,
		})
	}
	a.store.mu.RUnlock()

	writeJSON(w, 200, map[string]any{
		"workspaceId":    ws.ID,
		"servers":        list,
		"used":           len(list),
		"maxServers":     sub.MaxServers,
		"baseMaxServers": sub.BaseMaxServers, "bonusServers": sub.BonusServers,
	})
}

// validateAvatarDataURL 校验头像 Data URL 格式与体积，仅允许 PNG / JPEG / WebP 且解码后不超过 256KB。
func validateAvatarDataURL(raw string) (string, string) {
	v := strings.TrimSpace(raw)
	if v == "" {
		return "", "请先选择需要上传的头像图片"
	}
	allowedPrefixes := []string{
		"data:image/png;base64,",
		"data:image/jpeg;base64,",
		"data:image/webp;base64,",
	}
	matched := ""
	for _, p := range allowedPrefixes {
		if strings.HasPrefix(v, p) {
			matched = p
			break
		}
	}
	if matched == "" {
		return "", "头像仅支持 PNG、JPG 或 WebP 格式"
	}
	b64 := strings.TrimPrefix(v, matched)
	if len(b64) == 0 || len(b64) > (maxAvatarDecodedBytes*4/3+16) {
		return "", "头像文件过大，请控制在 256KB 以内"
	}
	decoded, err := base64.StdEncoding.DecodeString(b64)
	if err != nil || len(decoded) == 0 {
		return "", "头像图片数据无效，请重新选择"
	}
	if len(decoded) > maxAvatarDecodedBytes {
		return "", "头像文件过大，请控制在 256KB 以内"
	}
	return v, ""
}

// accountAvatarUploadHTTP 更新当前登录账号的自定义头像。
func (a *App) accountAvatarUploadHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Avatar string `json:"avatar"`
	}
	if !decode(w, r, &in) {
		return
	}
	avatar, errMsg := validateAvatarDataURL(in.Avatar)
	if errMsg != "" {
		fail(w, 400, errMsg)
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	idx := -1
	for i := range a.store.state.Users {
		if a.store.state.Users[i].ID == u.ID {
			idx = i
			break
		}
	}
	if idx < 0 {
		fail(w, 404, "账号不存在")
		return
	}
	prev := a.store.state.Users[idx].Avatar
	a.store.state.Users[idx].Avatar = avatar
	if err := a.store.saveLocked(); err != nil {
		a.store.state.Users[idx].Avatar = prev
		fail(w, 500, "保存头像失败")
		return
	}
	// 同步刷新内存会话中的头像快照
	a.mu.Lock()
	for k, s := range a.sessions {
		if s.User.ID == u.ID {
			s.User.Avatar = avatar
			a.sessions[k] = s
		}
	}
	a.mu.Unlock()
	writeJSON(w, 200, map[string]any{"ok": true, "avatar": avatar})
}

// accountAvatarDeleteHTTP 清除当前登录账号的自定义头像，恢复默认首字母头像。
func (a *App) accountAvatarDeleteHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	idx := -1
	for i := range a.store.state.Users {
		if a.store.state.Users[i].ID == u.ID {
			idx = i
			break
		}
	}
	if idx < 0 {
		fail(w, 404, "账号不存在")
		return
	}
	prev := a.store.state.Users[idx].Avatar
	a.store.state.Users[idx].Avatar = ""
	if err := a.store.saveLocked(); err != nil {
		a.store.state.Users[idx].Avatar = prev
		fail(w, 500, "清除头像失败")
		return
	}
	a.mu.Lock()
	for k, s := range a.sessions {
		if s.User.ID == u.ID {
			s.User.Avatar = ""
			a.sessions[k] = s
		}
	}
	a.mu.Unlock()
	writeJSON(w, 200, map[string]any{"ok": true})
}
