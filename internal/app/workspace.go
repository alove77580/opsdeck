// 作者：Lethe；创建日期：2026-12-20。
package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Workspace 是个人空间或组织的独立资源边界。
type Workspace struct {
	Deleting    bool      `json:"deleting,omitempty"` // 正在随账号清理，拒绝成员继续访问和接受邀请
	ID          string    `json:"id"`                 // 工作区编号
	Type        string    `json:"type"`               // personal 或 org
	Name        string    `json:"name"`               // 工作区名称
	OwnerUserID string    `json:"ownerUserId"`        // 所有者编号
	OwnerName   string    `json:"ownerName"`          // 所有者名称
	CreatedAt   time.Time `json:"createdAt"`          // 创建时间
}
type WorkspaceMember struct {
	WorkspaceID      string    `json:"workspaceId"`                // 工作区编号
	UserID           string    `json:"userId"`                     // 成员编号
	Username         string    `json:"username"`                   // 登录名
	Name             string    `json:"name"`                       // 姓名
	Email            string    `json:"email"`                      // 邮箱
	Avatar           string    `json:"avatar"`                     // 头像
	Role             string    `json:"role"`                       // 组织内角色
	RestrictServers  bool      `json:"restrictServers,omitempty"`  // 是否限制仅可见指定服务器
	AllowedServerIDs []string  `json:"allowedServerIds,omitempty"` // 获分配的组织服务器编号列表
	JoinedAt         time.Time `json:"joinedAt"`                   // 加入时间
}
type WorkspaceInvite struct {
	Token       string    `json:"token"`       // 高熵随机邀请凭证
	WorkspaceID string    `json:"workspaceId"` // 目标组织
	Role        string    `json:"role"`        // 加入后的角色
	MaxUses     int       `json:"maxUses"`     // 使用上限，零表示不限
	UsedCount   int       `json:"usedCount"`   // 已使用次数
	ExpiresAt   time.Time `json:"expiresAt"`   // 到期时间
	Revoked     bool      `json:"revoked"`     // 是否撤销
	CreatedBy   string    `json:"createdBy"`   // 创建人编号
	CreatedAt   time.Time `json:"createdAt"`   // 创建时间
}
type workspaceData struct {
	Workspaces []Workspace       `json:"workspaces"`
	Members    []WorkspaceMember `json:"members"`
	Invites    []WorkspaceInvite `json:"invites"`
}
type workspaceState struct {
	mu   sync.Mutex
	data workspaceData
}

func (a *App) applyWorkspaceQuotaLocked(sub *UserSubscription) {
	if spec, ok := a.effectivePlanSpecLocked(sub.Plan); ok {
		sub.MaxCreateOrgs, sub.MaxJoinOrgs, sub.MaxOrgMembers = spec.MaxCreateOrgs, spec.MaxJoinOrgs, spec.MaxOrgMembers
	}
}
func (a *App) initWorkspaces() error {
	a.workspaces = &workspaceState{}
	raw, err := os.ReadFile(filepath.Join(a.store.dir, "workspaces.json"))
	if err == nil {
		if err = json.Unmarshal(raw, &a.workspaces.data); err != nil {
			return errors.New("工作区数据损坏")
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	legacy := "ws_default"
	if isCloudMode() {
		for _, u := range a.store.state.Users {
			z, e := loadAuthzQ(context.Background(), a.collab.db, u.ID)
			if e != nil {
				return e
			}
			if z.Super {
				legacy = "ws_p_" + u.ID
				break
			}
		}
		if legacy == "ws_default" {
			for _, u := range a.store.state.Users {
				if u.Username == "admin" {
					legacy = "ws_p_" + u.ID
					break
				}
			}
		}
		if legacy == "ws_default" {
			return errors.New("旧资源迁移缺少超级管理员")
		}
	}
	for _, u := range a.store.state.Users {
		a.personalLocked(u)
	}
	for i := range a.store.state.Servers {
		if a.store.state.Servers[i].WorkspaceID == "" {
			a.store.state.Servers[i].WorkspaceID = legacy
		}
	}
	for i := range a.store.state.Databases {
		if a.store.state.Databases[i].WorkspaceID == "" {
			a.store.state.Databases[i].WorkspaceID = legacy
		}
	}
	for i := range a.store.state.Artifacts {
		if a.store.state.Artifacts[i].WorkspaceID == "" {
			a.store.state.Artifacts[i].WorkspaceID = legacy
		}
	}
	a.store.resourceWorkspaceDefaultsLocked(legacy)
	a.store.workspaceReady = true
	if err = a.saveWorkspacesLocked(); err != nil {
		return err
	}
	return a.store.saveLocked()
}

// resourceWorkspaceDefaultsLocked 让派生资源继承服务器的归属，避免后台任务丢失工作区。
func (s *Store) resourceWorkspaceDefaultsLocked(fallback string) {
	serverWS := func(id string) string {
		for _, v := range s.state.Servers {
			if v.ID == id && v.WorkspaceID != "" {
				return v.WorkspaceID
			}
		}
		return fallback
	}
	for i := range s.state.Tasks {
		if s.state.Tasks[i].WorkspaceID == "" {
			s.state.Tasks[i].WorkspaceID = serverWS(s.state.Tasks[i].ServerID)
			if d := s.state.Tasks[i].Database; d != nil && s.state.Tasks[i].ServerID == "" {
				for _, v := range s.state.Databases {
					if v.ID == d.ConnectionID {
						s.state.Tasks[i].WorkspaceID = v.WorkspaceID
						break
					}
				}
			}
		}
	}
	for i := range s.state.Scripts {
		if s.state.Scripts[i].WorkspaceID == "" {
			s.state.Scripts[i].WorkspaceID = serverWS(s.state.Scripts[i].ServerID)
		}
	}
}
func (a *App) saveWorkspacesLocked() error {
	return writeDistributionJSON(filepath.Join(a.store.dir, "workspaces.json"), a.workspaces.data)
}
func (a *App) personalLocked(u User) Workspace {
	id := "ws_p_" + u.ID
	if !isCloudMode() {
		return Workspace{ID: "ws_default", Type: "personal", Name: "默认空间", OwnerUserID: u.ID, OwnerName: userDisplay(u)}
	}
	for _, ws := range a.workspaces.data.Workspaces {
		if ws.ID == id {
			for i, m := range a.workspaces.data.Members {
				if m.WorkspaceID == id && m.UserID == u.ID {
					a.workspaces.data.Members[i].Role = "owner"
					return ws
				}
			}
			a.workspaces.data.Members = append(a.workspaces.data.Members, newWorkspaceMember(id, u, "owner", a.sessionNow()))
			return ws
		}
	}
	ws := Workspace{ID: id, Type: "personal", Name: "个人空间", OwnerUserID: u.ID, OwnerName: userDisplay(u), CreatedAt: a.sessionNow()}
	a.workspaces.data.Workspaces = append(a.workspaces.data.Workspaces, ws)
	a.workspaces.data.Members = append(a.workspaces.data.Members, newWorkspaceMember(ws.ID, u, "owner", a.sessionNow()))
	return ws
}

// migrateWorkspacePricing 仅为旧配置中缺失的字段填默认值，显式配置的零仍表示不限。
func (s *Store) migrateWorkspacePricing(raw []byte) error {
	var saved struct {
		Plans []map[string]json.RawMessage `json:"pricingPlans"`
	}
	if err := json.Unmarshal(raw, &saved); err != nil {
		return err
	}
	for i := range s.state.PricingPlans {
		if i >= len(saved.Plans) {
			break
		}
		p := &s.state.PricingPlans[i]
		spec, ok := planSpecFor(p.Code)
		if !ok {
			continue
		}
		if _, exists := saved.Plans[i]["maxCreateOrgs"]; !exists {
			p.MaxCreateOrgs = spec.MaxCreateOrgs
		}
		if _, exists := saved.Plans[i]["maxJoinOrgs"]; !exists {
			p.MaxJoinOrgs = spec.MaxJoinOrgs
		}
		if _, exists := saved.Plans[i]["maxOrgMembers"]; !exists {
			p.MaxOrgMembers = spec.MaxOrgMembers
		}
	}
	return nil
}
func newWorkspaceMember(id string, u User, role string, now time.Time) WorkspaceMember {
	return WorkspaceMember{WorkspaceID: id, UserID: u.ID, Username: u.Username, Name: u.Name, Email: u.Email, Avatar: u.Avatar, Role: role, JoinedAt: now}
}
func (a *App) ensurePersonalWorkspace(u User) (Workspace, error) {
	a.workspaces.mu.Lock()
	defer a.workspaces.mu.Unlock()
	if state := a.accountState(context.Background(), u.ID); state == "deleting" || state == "deleted" {
		return Workspace{}, httpError(409, "账号正在删除")
	}
	if !a.userExists(u.ID) {
		return Workspace{}, httpError(404, "账号不存在")
	}
	ws := a.personalLocked(u)
	return ws, a.saveWorkspacesLocked()
}
func (a *App) resolveRequestWorkspace(r *http.Request, u User) (Workspace, WorkspaceMember, error) {
	ws, err := a.ensurePersonalWorkspace(u)
	if err != nil {
		return Workspace{}, WorkspaceMember{}, err
	}
	if !isCloudMode() {
		return ws, newWorkspaceMember(ws.ID, u, "owner", a.sessionNow()), nil
	}
	id := strings.TrimSpace(r.Header.Get("X-OpsDeck-Workspace"))
	if id == "" {
		id = r.URL.Query().Get("workspaceId")
	}
	if id == "" {
		id = ws.ID
	}
	a.workspaces.mu.Lock()
	defer a.workspaces.mu.Unlock()
	return a.memberWorkspaceLocked(id, u.ID)
}
func (a *App) memberWorkspaceLocked(id, uid string) (Workspace, WorkspaceMember, error) {
	for _, ws := range a.workspaces.data.Workspaces {
		if ws.ID == id {
			if ws.Deleting {
				return Workspace{}, WorkspaceMember{}, httpError(409, "工作区正在删除")
			}
			for _, m := range a.workspaces.data.Members {
				if m.WorkspaceID == id && m.UserID == uid {
					return ws, m, nil
				}
			}
		}
	}
	return Workspace{}, WorkspaceMember{}, httpError(403, "无权访问此工作区")
}
func resourceBelongsToWorkspace(wsID, activeWSID string) bool {
	if isCloudMode() {
		return wsID == activeWSID
	}
	return wsID == "" || wsID == "ws_default" || wsID == activeWSID
}

type workspaceContextKey struct{}

func requestWorkspaceID(r *http.Request) string {
	if ws, ok := r.Context().Value(workspaceContextKey{}).(Workspace); ok {
		return ws.ID
	}
	return "ws_default"
}

func workspacePermission(perm string) bool {
	for _, prefix := range []string{"server.", "database.", "task.", "artifact.", "script.", "backup.", "terminal.", "file.", "site.", "container.", "compose.", "schedule.", "release."} {
		if strings.HasPrefix(perm, prefix) {
			return true
		}
	}
	return false
}
func workspaceRolePermission(role, perm string) bool {
	if !workspacePermission(perm) {
		return false
	}
	if role == "owner" || role == "admin" || role == "ops" {
		return true
	}
	read := strings.HasSuffix(perm, ".view") || perm == "database.metadata" || perm == "database.query"
	if role == "viewer" {
		return read
	}
	if role == "developer" {
		return read || strings.Contains(perm, "release") || perm == "task.create" || perm == "artifact.upload"
	}
	return false
}

// checkWorkspaceResourcePath 对路径资源统一校验，即使全站超级管理员也不能绕过。
func (a *App) checkWorkspaceResourcePath(w http.ResponseWriter, r *http.Request, wsID string) bool {
	id := r.PathValue("id")
	if id == "" {
		return true
	}
	allowed := true
	a.store.mu.RLock()
	switch {
	case strings.HasPrefix(r.URL.Path, "/api/artifacts/"):
		allowed = false
		for _, v := range a.store.state.Artifacts {
			if v.ID == id && resourceBelongsToWorkspace(v.WorkspaceID, wsID) {
				allowed = true
				break
			}
		}
	case strings.HasPrefix(r.URL.Path, "/api/tasks/"), strings.HasPrefix(r.URL.Path, "/api/database-releases/"):
		allowed = false
		for _, v := range a.store.state.Tasks {
			if v.ID == id && resourceBelongsToWorkspace(v.WorkspaceID, wsID) {
				allowed = true
				break
			}
		}
	}
	a.store.mu.RUnlock()
	if !allowed {
		fail(w, 404, "资源不存在或无权访问")
	}
	return allowed
}
func (a *App) workspaceQuota(uid string) UserSubscription {
	a.store.mu.RLock()
	defer a.store.mu.RUnlock()
	for _, u := range a.store.state.Users {
		if u.ID == uid {
			return a.effectiveSubscriptionLocked(u, a.sessionNow())
		}
	}
	return UserSubscription{}
}
func (a *App) orgCountsLocked(uid string) (created, joined int) {
	for _, ws := range a.workspaces.data.Workspaces {
		if ws.Type != "org" {
			continue
		}
		if ws.OwnerUserID == uid {
			created++
		}
		for _, m := range a.workspaces.data.Members {
			if m.WorkspaceID == ws.ID && m.UserID == uid {
				joined++
			}
		}
	}
	return
}
func (a *App) memberCountLocked(id string) int {
	n := 0
	for _, m := range a.workspaces.data.Members {
		if m.WorkspaceID == id {
			n++
		}
	}
	return n
}
func validWorkspaceRole(role string) bool {
	return role == "admin" || role == "ops" || role == "developer" || role == "viewer"
}
func (a *App) workspaceViewsLocked(uid string) []map[string]any {
	out := []map[string]any{}
	if !isCloudMode() {
		a.store.mu.RLock()
		count := len(a.store.state.Servers)
		a.store.mu.RUnlock()
		out = append(out, map[string]any{"id": "ws_default", "type": "personal", "name": "默认空间", "role": "owner", "serverCount": count, "memberCount": 1, "maxMembers": 0, "ownerUserId": uid})
	}
	for _, ws := range a.workspaces.data.Workspaces {
		_, m, e := a.memberWorkspaceLocked(ws.ID, uid)
		if e != nil {
			continue
		}
		q := a.workspaceQuota(ws.OwnerUserID)
		restrictSrv := m.Role != "owner" && m.Role != "admin" && m.RestrictServers
		allowedSrv := map[string]bool{}
		if restrictSrv {
			for _, sid := range m.AllowedServerIDs {
				allowedSrv[sid] = true
			}
		}
		serverCount := 0
		a.store.mu.RLock()
		for _, s := range a.store.state.Servers {
			if resourceBelongsToWorkspace(s.WorkspaceID, ws.ID) && (!restrictSrv || allowedSrv[s.ID]) {
				serverCount++
			}
		}
		a.store.mu.RUnlock()
		out = append(out, map[string]any{"id": ws.ID, "type": ws.Type, "name": ws.Name, "role": m.Role, "memberCount": a.memberCountLocked(ws.ID), "maxMembers": q.MaxOrgMembers, "serverCount": serverCount, "ownerUserId": ws.OwnerUserID, "ownerName": ws.OwnerName, "createdAt": ws.CreatedAt})
	}
	return out
}
func (a *App) registerWorkspace(m *http.ServeMux) {
	a.route(m, "GET /api/scripts", "script.view", a.workspaceScriptsHTTP)
	a.route(m, "POST /api/scripts", "script.save", a.workspaceScriptsHTTP)
	a.route(m, "DELETE /api/scripts/{id}", "script.save", a.workspaceScriptsHTTP)
	m.HandleFunc("GET /api/workspaces", a.workspacesHTTP)
	m.HandleFunc("POST /api/workspaces", a.workspacesHTTP)
	for _, pattern := range []string{"PATCH /api/workspaces/{id}", "DELETE /api/workspaces/{id}", "GET /api/workspaces/{id}/members", "PATCH /api/workspaces/{id}/members/{userId}", "DELETE /api/workspaces/{id}/members/{userId}", "GET /api/workspaces/{id}/invites", "POST /api/workspaces/{id}/invites", "DELETE /api/workspaces/{id}/invites/{token}"} {
		m.HandleFunc(pattern, a.workspaceItemHTTP)
	}
	m.HandleFunc("GET /api/invites/{token}", a.workspaceInviteHTTP)
	m.HandleFunc("POST /api/invites/{token}/accept", a.workspaceInviteHTTP)
}

// workspaceScriptsHTTP 为桌面端提供工作区级脚本入口，远端验证仍复用服务器脚本接口。
func (a *App) workspaceScriptsHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	if r.Method == "GET" {
		z, err := a.authzFor(r, u.ID)
		if err != nil {
			failErr(w, err)
			return
		}
		out := []RemoteScript{}
		a.store.mu.RLock()
		for _, v := range a.store.state.Scripts {
			if z.canServer("script.view", v.ServerID) && resourceBelongsToWorkspace(v.WorkspaceID, requestWorkspaceID(r)) {
				out = append(out, v)
			}
		}
		a.store.mu.RUnlock()
		writeJSON(w, 200, out)
		return
	}
	if r.Method == "POST" {
		var in struct {
			ServerID string `json:"serverId"`
			Name     string `json:"name"`
			Path     string `json:"path"`
		}
		if !decode(w, r, &in) {
			return
		}
		if !a.canServerReq(r, u, "script.save", in.ServerID) {
			fail(w, 404, "服务器不存在或无权访问")
			return
		}
		r.SetPathValue("id", in.ServerID)
		raw, _ := json.Marshal(map[string]string{"name": in.Name, "path": in.Path})
		r.Body = io.NopCloser(bytes.NewReader(raw))
		a.bindScriptHTTP(w, r)
		return
	}
	var target RemoteScript
	a.store.mu.RLock()
	for _, v := range a.store.state.Scripts {
		if v.ID == r.PathValue("id") && resourceBelongsToWorkspace(v.WorkspaceID, requestWorkspaceID(r)) {
			target = v
			break
		}
	}
	a.store.mu.RUnlock()
	if target.ID == "" || !a.canServerReq(r, u, "script.save", target.ServerID) {
		fail(w, 404, "脚本不存在或无权访问")
		return
	}
	r.SetPathValue("id", target.ServerID)
	r.SetPathValue("script", target.ID)
	a.unbindScriptHTTP(w, r)
}

// deleteWorkspaceServerHTTP 仅移除已授权的服务器连接，保留任务历史以便审计。
func (a *App) deleteWorkspaceServerHTTP(w http.ResponseWriter, r *http.Request) {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	id := r.PathValue("id")
	if a.backupBusy[id] {
		fail(w, 409, "服务器正在维护备份，暂不能移除")
		return
	}
	for _, t := range a.store.state.Tasks {
		if t.ServerID == id && (activeStatus(t.Status) || t.Status == "scheduled") {
			fail(w, 409, "服务器仍有待执行或活动任务，暂不能移除")
			return
		}
	}
	index := -1
	for i, s := range a.store.state.Servers {
		if s.ID == id && resourceBelongsToWorkspace(s.WorkspaceID, requestWorkspaceID(r)) {
			index = i
			break
		}
	}
	if index < 0 {
		fail(w, 404, "服务器不存在或无权访问")
		return
	}
	old := a.store.state.Servers
	next := append([]Server(nil), old[:index]...)
	next = append(next, old[index+1:]...)
	a.store.state.Servers = next
	if err := a.store.saveLocked(); err != nil {
		a.store.state.Servers = old
		fail(w, 500, "移除服务器连接失败")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
func (a *App) workspacesHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	ws, _, e := a.resolveRequestWorkspace(r, u)
	if e != nil {
		failErr(w, e)
		return
	}
	a.workspaces.mu.Lock()
	defer a.workspaces.mu.Unlock()
	created, joined := a.orgCountsLocked(u.ID)
	q := a.workspaceQuota(u.ID)
	if r.Method == "GET" {
		writeJSON(w, 200, map[string]any{"workspaces": a.workspaceViewsLocked(u.ID), "currentWorkspaceId": ws.ID, "quota": map[string]int{"createdOrgs": created, "maxCreateOrgs": q.MaxCreateOrgs, "joinedOrgs": joined, "maxJoinOrgs": q.MaxJoinOrgs}})
		return
	}
	var in struct {
		Name string `json:"name"`
	}
	if !decode(w, r, &in) {
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len([]rune(in.Name)) > 100 {
		fail(w, 400, "请填写有效的组织名称")
		return
	}
	if q.MaxCreateOrgs > 0 && created >= q.MaxCreateOrgs {
		fail(w, 403, "已达到套餐创建组织上限")
		return
	}
	if q.MaxJoinOrgs > 0 && joined >= q.MaxJoinOrgs {
		fail(w, 403, "已达到套餐加入组织上限")
		return
	}
	ws = Workspace{ID: "ws_o_" + newID(), Type: "org", Name: in.Name, OwnerUserID: u.ID, OwnerName: userDisplay(u), CreatedAt: a.sessionNow()}
	a.mutateWorkspace(w, func() {
		a.workspaces.data.Workspaces = append(a.workspaces.data.Workspaces, ws)
		a.workspaces.data.Members = append(a.workspaces.data.Members, newWorkspaceMember(ws.ID, u, "owner", a.sessionNow()))
	}, ws, 201)
}

// mutateWorkspace 在持久化失败时回滚整个小型元数据快照，调用者持有工作区锁。
func (a *App) mutateWorkspace(w http.ResponseWriter, fn func(), result any, status int) {
	old := a.workspaces.data
	old.Workspaces = append([]Workspace(nil), old.Workspaces...)
	old.Members = append([]WorkspaceMember(nil), old.Members...)
	old.Invites = append([]WorkspaceInvite(nil), old.Invites...)
	fn()
	if err := a.saveWorkspacesLocked(); err != nil {
		a.workspaces.data = old
		fail(w, 500, "保存工作区失败")
		return
	}
	writeJSON(w, status, result)
}
func (a *App) workspaceItemHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	a.workspaces.mu.Lock()
	defer a.workspaces.mu.Unlock()
	id := r.PathValue("id")
	ws, member, e := a.memberWorkspaceLocked(id, u.ID)
	if e != nil {
		fail(w, 403, "无权访问此工作区")
		return
	}
	management := member.Role == "owner" || member.Role == "admin"
	members := strings.Contains(r.URL.Path, "/members")
	invites := strings.Contains(r.URL.Path, "/invites")
	if members && r.Method == "GET" {
		out := []WorkspaceMember{}
		for _, v := range a.workspaces.data.Members {
			if v.WorkspaceID == id {
				out = append(out, v)
			}
		}
		writeJSON(w, 200, out)
		return
	}
	if ws.Type != "org" {
		fail(w, 403, "个人空间不能执行组织管理操作")
		return
	}
	target := r.PathValue("userId")
	selfExit := members && r.Method == "DELETE" && target == u.ID
	if !management && !selfExit {
		fail(w, 403, "仅组织所有者或管理员可操作")
		return
	}
	if invites {
		a.workspaceInvitesLocked(w, r, ws, u)
		return
	}
	if members {
		index := -1
		for i, v := range a.workspaces.data.Members {
			if v.WorkspaceID == id && v.UserID == target {
				index = i
				break
			}
		}
		if index < 0 {
			fail(w, 404, "成员不存在")
			return
		}
		existing := a.workspaces.data.Members[index]
		if existing.Role == "owner" {
			fail(w, 403, "不能修改或移除组织所有者，请先解散组织")
			return
		}
		if r.Method == "PATCH" {
			var in struct {
				Role             *string   `json:"role"`
				RestrictServers  *bool     `json:"restrictServers"`
				AllowedServerIDs *[]string `json:"allowedServerIds"`
			}
			if !decode(w, r, &in) {
				return
			}
			if in.Role != nil && !validWorkspaceRole(*in.Role) {
				fail(w, 400, "组织角色无效或无权分配")
				return
			}
			var cleanedServers []string
			if in.AllowedServerIDs != nil {
				validSet := map[string]bool{}
				a.store.mu.RLock()
				for _, srv := range a.store.state.Servers {
					if resourceBelongsToWorkspace(srv.WorkspaceID, id) {
						validSet[srv.ID] = true
					}
				}
				a.store.mu.RUnlock()
				seen := map[string]bool{}
				for _, sid := range *in.AllowedServerIDs {
					sid = strings.TrimSpace(sid)
					if sid != "" && validSet[sid] && !seen[sid] {
						seen[sid] = true
						cleanedServers = append(cleanedServers, sid)
					}
				}
			}
			a.mutateWorkspace(w, func() {
				if in.Role != nil {
					a.workspaces.data.Members[index].Role = *in.Role
				}
				if in.RestrictServers != nil {
					a.workspaces.data.Members[index].RestrictServers = *in.RestrictServers
				}
				if in.AllowedServerIDs != nil {
					a.workspaces.data.Members[index].AllowedServerIDs = cleanedServers
				}
			}, map[string]bool{"ok": true}, 200)
			return
		}
		a.mutateWorkspace(w, func() {
			a.workspaces.data.Members = append(a.workspaces.data.Members[:index], a.workspaces.data.Members[index+1:]...)
		}, map[string]bool{"ok": true}, 200)
		return
	}
	if r.Method == "DELETE" {
		if member.Role != "owner" {
			fail(w, 403, "仅所有者可以解散组织")
			return
		}
		a.mutateWorkspace(w, func() {
			next := []Workspace{}
			for _, v := range a.workspaces.data.Workspaces {
				if v.ID != id {
					next = append(next, v)
				}
			}
			a.workspaces.data.Workspaces = next
			ms := []WorkspaceMember{}
			for _, v := range a.workspaces.data.Members {
				if v.WorkspaceID != id {
					ms = append(ms, v)
				}
			}
			a.workspaces.data.Members = ms
			for i := range a.workspaces.data.Invites {
				if a.workspaces.data.Invites[i].WorkspaceID == id {
					a.workspaces.data.Invites[i].Revoked = true
				}
			}
		}, map[string]bool{"ok": true}, 200)
		return
	}
	var in struct {
		Name string `json:"name"`
	}
	if !decode(w, r, &in) {
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len([]rune(in.Name)) > 100 {
		fail(w, 400, "组织名称无效")
		return
	}
	a.mutateWorkspace(w, func() {
		for i := range a.workspaces.data.Workspaces {
			if a.workspaces.data.Workspaces[i].ID == id {
				a.workspaces.data.Workspaces[i].Name = in.Name
			}
		}
	}, map[string]bool{"ok": true}, 200)
}
func (a *App) workspaceInvitesLocked(w http.ResponseWriter, r *http.Request, ws Workspace, u User) {
	if r.Method == "GET" {
		out := []WorkspaceInvite{}
		for _, v := range a.workspaces.data.Invites {
			if v.WorkspaceID == ws.ID {
				out = append(out, v)
			}
		}
		writeJSON(w, 200, out)
		return
	}
	if r.Method == "DELETE" {
		for i, v := range a.workspaces.data.Invites {
			if v.WorkspaceID == ws.ID && v.Token == r.PathValue("token") {
				a.mutateWorkspace(w, func() { a.workspaces.data.Invites[i].Revoked = true }, map[string]bool{"ok": true}, 200)
				return
			}
		}
		fail(w, 404, "邀请不存在")
		return
	}
	var in struct {
		Role         string `json:"role"`
		ExpiresHours *int   `json:"expiresHours"`
		MaxUses      int    `json:"maxUses"`
	}
	if !decode(w, r, &in) {
		return
	}
	hours := 168
	if in.ExpiresHours != nil {
		hours = *in.ExpiresHours
	}
	if !validWorkspaceRole(in.Role) || hours < 1 || hours > 720 || in.MaxUses < 0 {
		fail(w, 400, "邀请角色、有效期或次数无效")
		return
	}
	token, err := oauthRandom()
	if err != nil {
		fail(w, 500, "生成邀请失败")
		return
	}
	inv := WorkspaceInvite{Token: token, WorkspaceID: ws.ID, Role: in.Role, MaxUses: in.MaxUses, ExpiresAt: a.sessionNow().Add(time.Duration(hours) * time.Hour), CreatedBy: u.ID, CreatedAt: a.sessionNow()}
	scheme := "http"
	if r.TLS != nil || a.secure {
		scheme = "https"
	}
	a.mutateWorkspace(w, func() { a.workspaces.data.Invites = append(a.workspaces.data.Invites, inv) }, map[string]any{"invite": inv, "inviteUrl": scheme + "://" + r.Host + "/invite/" + token}, 201)
}
func (a *App) workspaceInviteHTTP(w http.ResponseWriter, r *http.Request) {
	var u User
	if r.Method == "POST" {
		var ok bool
		u, ok = a.require(w, r, "")
		if !ok {
			return
		}
		if _, e := a.ensurePersonalWorkspace(u); e != nil {
			failErr(w, e)
			return
		}
	}
	a.workspaces.mu.Lock()
	defer a.workspaces.mu.Unlock()
	index := -1
	var inv WorkspaceInvite
	var ws Workspace
	for i, v := range a.workspaces.data.Invites {
		if v.Token == r.PathValue("token") {
			index = i
			inv = v
			break
		}
	}
	for _, v := range a.workspaces.data.Workspaces {
		if v.ID == inv.WorkspaceID && v.Type == "org" {
			ws = v
			break
		}
	}
	reason := ""
	switch {
	case index < 0 || ws.ID == "" || ws.Deleting:
		reason = "邀请不存在"
	case inv.Revoked:
		reason = "邀请已撤销"
	case !a.sessionNow().Before(inv.ExpiresAt):
		reason = "邀请已过期"
	case inv.MaxUses > 0 && inv.UsedCount >= inv.MaxUses:
		reason = "邀请次数已用尽"
	}
	if r.Method == "GET" {
		remaining := -1
		if inv.MaxUses > 0 {
			remaining = inv.MaxUses - inv.UsedCount
		}
		writeJSON(w, 200, map[string]any{"valid": reason == "", "workspaceName": ws.Name, "workspaceId": ws.ID, "role": inv.Role, "expiresAt": inv.ExpiresAt, "remainingUses": remaining, "reason": reason})
		return
	}
	if reason != "" {
		fail(w, 400, reason)
		return
	}
	if _, _, err := a.memberWorkspaceLocked(ws.ID, u.ID); err == nil {
		writeJSON(w, 200, map[string]any{"workspace": ws, "joined": true})
		return
	}
	_, joined := a.orgCountsLocked(u.ID)
	if a.accountState(r.Context(), ws.OwnerUserID) != "active" {
		fail(w, 403, "组织所有者账号不可用，暂不能加入")
		return
	}
	q := a.workspaceQuota(u.ID)
	ownerQuota := a.workspaceQuota(ws.OwnerUserID)
	if q.MaxJoinOrgs > 0 && joined >= q.MaxJoinOrgs {
		fail(w, 403, "已达到套餐加入组织上限")
		return
	}
	if ownerQuota.MaxOrgMembers > 0 && a.memberCountLocked(ws.ID) >= ownerQuota.MaxOrgMembers {
		fail(w, 403, "组织已达到所有者套餐成员上限")
		return
	}
	a.mutateWorkspace(w, func() {
		a.workspaces.data.Members = append(a.workspaces.data.Members, newWorkspaceMember(ws.ID, u, inv.Role, a.sessionNow()))
		a.workspaces.data.Invites[index].UsedCount++
	}, map[string]any{"workspace": ws, "joined": true}, 200)
}
