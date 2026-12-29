// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"net/http"
	"strings"
)

// roleScope 是角色的一条数据授权记录。
type roleScope struct {
	ID           string `json:"id,omitempty"`         // 授权记录编号
	ResourceKind string `json:"resourceKind"`         // project 项目、server 服务器、database 数据库连接
	Selector     string `json:"selector"`             // specified 指定、joined 参与、owned 负责、all 全部
	ItemScope    string `json:"itemScope,omitempty"`  // 项目内工作项范围：self 本人、self_and_subordinates 本人及下级、all 全部
	ResourceID   string `json:"resourceId,omitempty"` // 指定资源编号
}

// roleGrant 是用户持有的一个有效角色；能力只在本角色的数据范围内生效。
type roleGrant struct {
	RoleID string          // 角色编号
	Code   string          // 角色编码
	Name   string          // 角色名称
	Super  bool            // 是否超级管理员
	Perms  map[string]bool // 本角色能力
	Scopes []roleScope     // 本角色数据授权
}

// authz 是一次请求中当前账号的完整授权快照，每个请求从数据库实时加载。
type authz struct {
	PlanProjects       bool            // 本次授权加载时的套餐项目权益状态
	Cloud              bool            // 云端资源权限必须受工作区边界约束
	WorkspaceRole      string          // 当前工作区成员角色
	WorkspaceServers   map[string]bool // 当前工作区服务器快照
	WorkspaceDatabases map[string]bool // 当前工作区数据库快照
	UserID             string          // 当前用户
	Super              bool            // 是否持有有效超级管理员角色
	Grants             []roleGrant     // 有效角色
	Epoch              int64           // 全局权限版本
}

// has 判断任一角色具备该能力（不涉及数据范围，用于页面与全局能力）。
func (z *authz) has(perm string) bool {
	if z == nil {
		return false
	}
	if z.Cloud && workspacePermission(perm) {
		return workspaceRolePermission(z.WorkspaceRole, perm)
	}
	if z.Super {
		return true
	}
	for _, g := range z.Grants {
		if g.Perms[perm] {
			return true
		}
	}
	return false
}

// resourceAllowed 判断某角色内同时具备能力与覆盖该服务器/数据库的授权。
func (z *authz) resourceAllowed(kind, perm, id string) bool {
	if z == nil {
		return false
	}
	if z.Cloud {
		if !workspaceRolePermission(z.WorkspaceRole, perm) {
			return false
		}
		if id == "\x00all-only" {
			return true
		}
		if kind == "server" {
			return z.WorkspaceServers[id]
		}
		if kind == "database" {
			return z.WorkspaceDatabases[id]
		}
		return false
	}
	if z.Super {
		return true
	}
	for _, g := range z.Grants {
		if !g.Perms[perm] {
			continue
		}
		for _, s := range g.Scopes {
			if s.ResourceKind == kind && (s.Selector == "all" || (s.Selector == "specified" && s.ResourceID == id && id != "")) {
				return true
			}
		}
	}
	return false
}

func (z *authz) canServer(perm, id string) bool   { return z.resourceAllowed("server", perm, id) }
func (z *authz) canDatabase(perm, id string) bool { return z.resourceAllowed("database", perm, id) }

// canAllResources 用于新建服务器或数据库连接：同一角色需具备能力与“全部”范围。
func (z *authz) canAllResources(kind, perm string) bool {
	return z.resourceAllowed(kind, perm, "\x00all-only")
}

// projectRef 是判断项目授权所需的事实。
type projectRef struct {
	ID      string // 项目编号
	OwnerID string // 负责人
	Member  bool   // 当前用户是否为有效成员
}

// workRef 是判断工作项授权所需的事实。
type workRef struct {
	Project      projectRef // 所属项目
	AssigneeID   string     // 主要负责人
	Collaborator bool       // 当前用户是否为协作人
	Subordinate  bool       // 负责人是否为当前用户在该项目有效汇报链上的下级
}

func (z *authz) projectScopeMatch(s roleScope, p projectRef) bool {
	if s.ResourceKind != "project" {
		return false
	}
	switch s.Selector {
	case "all":
		return true
	case "specified":
		return s.ResourceID != "" && s.ResourceID == p.ID
	case "joined":
		return p.Member
	case "owned":
		return p.OwnerID == z.UserID
	}
	return false
}

// canProject 项目级能力：同一角色具备能力且项目授权覆盖该项目。
func (z *authz) canProject(perm string, p projectRef) bool {
	if z == nil {
		return false
	}
	if z.Super {
		return true
	}
	for _, g := range z.Grants {
		if !g.Perms[perm] {
			continue
		}
		for _, s := range g.Scopes {
			if z.projectScopeMatch(s, p) {
				return true
			}
		}
	}
	return false
}

// canWork 工作项级能力：同一条授权记录同时满足项目选择与工作项范围，禁止跨记录拼接。
func (z *authz) canWork(perm string, w workRef) bool {
	if z == nil {
		return false
	}
	if z.Super {
		return true
	}
	self := w.AssigneeID == z.UserID || w.Collaborator
	for _, g := range z.Grants {
		if !g.Perms[perm] {
			continue
		}
		for _, s := range g.Scopes {
			if !z.projectScopeMatch(s, w.Project) {
				continue
			}
			switch s.ItemScope {
			case "all":
				return true
			case "self_and_subordinates":
				if self || w.Subordinate {
					return true
				}
			case "self", "":
				if self {
					return true
				}
			}
		}
	}
	return false
}

// workScopeAll 判断在项目内是否对全部工作项有该能力（用于分配给他人等需要全局范围的动作）。
func (z *authz) workScopeAll(perm string, p projectRef) bool {
	return z.canWork(perm, workRef{Project: p, AssigneeID: "\x00other"})
}

// loadAuthz 从数据库加载账号授权；账号非有效状态时返回空授权。
func (a *App) loadAuthz(ctx context.Context, userID string) (*authz, error) {
	z, err := loadAuthzQ(ctx, a.collab.db, userID)
	if err == nil {
		ctx = a.withCollabAccountSnapshot(ctx)
		z.PlanProjects = ctx.Value(collabAccountSnapshotKey{}).(collabAccountSnapshot).Projects[userID]
		a.attachPlanProjectGrant(ctx, a.collab.db, z)
	}
	return z, err
}

// loadAuthzQT 在指定事务或连接上加载授权并叠加套餐项目进度权益。
func (a *App) loadAuthzQT(ctx context.Context, q queryer, userID string) (*authz, error) {
	snapshot, ok := ctx.Value(collabAccountSnapshotKey{}).(collabAccountSnapshot)
	if !ok {
		return nil, httpError(500, "事务鉴权缺少账号权益快照")
	}
	z, err := loadAuthzQ(ctx, q, userID)
	if err == nil {
		z.PlanProjects = snapshot.Projects[userID]
		a.attachPlanProjectGrant(ctx, q, z)
	}
	return z, err
}

// loadAuthzQ 在指定事务或连接上加载授权，事务内可看到尚未提交的成员与角色变化。
func loadAuthzQ(ctx context.Context, q queryer, userID string) (*authz, error) {
	z := &authz{UserID: userID, Epoch: authzEpoch(ctx, q)}
	rows, err := q.QueryContext(ctx, `SELECT r.id, r.code, r.name, r.system_kind FROM user_roles ur
		JOIN roles r ON r.id = ur.role_id
		JOIN account_lifecycle l ON l.user_id = ur.user_id AND l.state = 'active'
		WHERE ur.user_id = ? AND r.enabled = 1 ORDER BY r.code`, userID)
	if err != nil {
		return nil, err
	}
	index := map[string]int{}
	for rows.Next() {
		var g roleGrant
		var kind string
		if err = rows.Scan(&g.RoleID, &g.Code, &g.Name, &kind); err != nil {
			rows.Close()
			return nil, err
		}
		g.Super = kind == "super"
		g.Perms = map[string]bool{}
		z.Super = z.Super || g.Super
		index[g.RoleID] = len(z.Grants)
		z.Grants = append(z.Grants, g)
	}
	rows.Close()
	if len(z.Grants) == 0 {
		return z, nil
	}
	ids := make([]any, 0, len(index))
	for id := range index {
		ids = append(ids, id)
	}
	rows, err = q.QueryContext(ctx, `SELECT role_id, permission_code FROM role_permissions WHERE role_id IN (`+placeholders(len(ids))+`)`, ids...)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var roleID, code string
		if err = rows.Scan(&roleID, &code); err != nil {
			rows.Close()
			return nil, err
		}
		// 只认可代码目录中仍注册的能力，防止残留编码意外放行。
		if _, ok := permissionIndex[code]; ok {
			z.Grants[index[roleID]].Perms[code] = true
		}
	}
	rows.Close()
	rows, err = q.QueryContext(ctx, `SELECT id, role_id, resource_kind, selector, COALESCE(item_scope,''), COALESCE(resource_id,'') FROM role_scopes WHERE role_id IN (`+placeholders(len(ids))+`)`, ids...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var s roleScope
		var roleID string
		if err = rows.Scan(&s.ID, &roleID, &s.ResourceKind, &s.Selector, &s.ItemScope, &s.ResourceID); err != nil {
			return nil, err
		}
		z.Grants[index[roleID]].Scopes = append(z.Grants[index[roleID]].Scopes, s)
	}
	return z, rows.Err()
}

type authzContextKey struct{}

// userContextKey 仅复用本次请求中间件已经校验的账号。
type userContextKey struct{}

// authzFor 返回请求内缓存的授权，未缓存时实时加载。
func (a *App) authzFor(r *http.Request, userID string) (*authz, error) {
	if z, ok := r.Context().Value(authzContextKey{}).(*authz); ok && z.UserID == userID {
		return z, nil
	}
	z, err := a.loadAuthz(r.Context(), userID)
	if err != nil || !isCloudMode() {
		return z, err
	}
	var u User
	a.store.mu.RLock()
	for _, v := range a.store.state.Users {
		if v.ID == userID {
			u = v
			break
		}
	}
	a.store.mu.RUnlock()
	ws, m, err := a.resolveRequestWorkspace(r, u)
	if err != nil {
		return nil, err
	}
	z.Cloud = true
	z.WorkspaceRole = m.Role
	z.WorkspaceServers = map[string]bool{}
	z.WorkspaceDatabases = map[string]bool{}
	restrictSrv := m.Role != "owner" && m.Role != "admin" && m.RestrictServers
	allowedSrv := map[string]bool{}
	if restrictSrv {
		for _, sid := range m.AllowedServerIDs {
			allowedSrv[sid] = true
		}
	}
	a.store.mu.RLock()
	defer a.store.mu.RUnlock()
	for _, v := range a.store.state.Servers {
		if resourceBelongsToWorkspace(v.WorkspaceID, ws.ID) && (!restrictSrv || allowedSrv[v.ID]) {
			z.WorkspaceServers[v.ID] = true
		}
	}
	for _, v := range a.store.state.Databases {
		if resourceBelongsToWorkspace(v.WorkspaceID, ws.ID) {
			z.WorkspaceDatabases[v.ID] = true
		}
	}
	return z, nil
}

// accountState 读取生命周期状态；不存在记录视为未迁移账号，一律拒绝。
func (a *App) accountState(ctx context.Context, userID string) string {
	var state string
	if err := a.collab.db.QueryRowContext(ctx, `SELECT state FROM account_lifecycle WHERE user_id = ?`, userID).Scan(&state); err != nil {
		return ""
	}
	return state
}

// require 校验登录、账号有效状态及能力；perm 为空时只要求登录。旧角色不再参与任何放行。
func (a *App) require(w http.ResponseWriter, r *http.Request, perm string) (User, bool) {
	u, ok := a.user(r)
	if !ok {
		fail(w, 401, "请先登录")
		return u, false
	}
	if perm == "" {
		return u, true
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		fail(w, 500, "权限数据读取失败")
		return u, false
	}
	if !z.has(perm) {
		fail(w, 403, "当前账号没有此操作权限")
		return u, false
	}
	return u, true
}

// can 判断用户具备全局能力，供非 HTTP 入口与细分判断使用。
func (a *App) can(r *http.Request, u User, perm string) bool {
	z, err := a.authzFor(r, u.ID)
	return err == nil && z.has(perm)
}

// canServerReq 判断请求账号对服务器的能力。
func (a *App) canServerReq(r *http.Request, u User, perm, serverID string) bool {
	z, err := a.authzFor(r, u.ID)
	return err == nil && z.canServer(perm, serverID)
}

// canDatabaseReq 判断请求账号对数据库连接的能力。
func (a *App) canDatabaseReq(r *http.Request, u User, perm, databaseID string) bool {
	z, err := a.authzFor(r, u.ID)
	return err == nil && z.canDatabase(perm, databaseID)
}

// routePermission 记录接口与能力的映射，作为交付的权限映射表来源。
type routePermission struct {
	Pattern string `json:"pattern"` // 方法与路径
	Perm    string `json:"perm"`    // 所需能力，空值表示仅需登录
	Scope   string `json:"scope"`   // 自动校验的资源范围：server、database、task 或空
}

// route 注册接口并在进入处理器前校验登录、能力和路径中的服务器/数据库/任务范围。
// 处理器内部的细分判断（例如 SQL 读写、发布类型）作为额外约束，不能放宽这里的校验。
func (a *App) route(m *http.ServeMux, pattern, perm string, h http.HandlerFunc) {
	scope := ""
	switch {
	case strings.Contains(pattern, "/api/database-releases/{id}"):
		scope = "database-task"
	case strings.Contains(pattern, "/api/servers/{id}"):
		scope = "server"
	case strings.Contains(pattern, "/api/databases/{id}"), strings.Contains(pattern, "/api/release-databases/{id}"):
		scope = "database"
	case strings.Contains(pattern, "/api/tasks/{id}"):
		scope = "task"
	}
	a.routeTableMu.Lock()
	a.routeTable = append(a.routeTable, routePermission{Pattern: pattern, Perm: perm, Scope: scope})
	a.routeTableMu.Unlock()
	m.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
		u, ok := a.user(r)
		if !ok {
			fail(w, 401, "请先登录")
			return
		}
		z, err := a.authzFor(r, u.ID)
		if err != nil {
			failErr(w, err)
			return
		}
		if isCloudMode() && pattern == "POST /api/users" && !z.Super {
			fail(w, 403, "云端模式请通过组织邀请链接添加成员")
			return
		}
		if isCloudMode() {
			ws, _, e := a.resolveRequestWorkspace(r, u)
			if e != nil {
				failErr(w, e)
				return
			}
			r = r.WithContext(context.WithValue(r.Context(), workspaceContextKey{}, ws))
			if !a.checkWorkspaceResourcePath(w, r, ws.ID) {
				return
			}
		}
		if perm != "" && !z.has(perm) {
			fail(w, 403, "当前账号没有此操作权限")
			return
		}
		if !a.checkRouteEntitlement(w, u, pattern, perm) {
			return
		}
		id := r.PathValue("id")
		switch scope {
		case "database-task":
			if !a.databaseTaskScope(id, perm, z) {
				fail(w, 404, "数据库发布任务不存在或无权访问")
				return
			}
		case "server":
			if !z.canServer(perm, id) {
				fail(w, 404, "服务器不存在或无权访问")
				return
			}
		case "database":
			if !z.canDatabase(perm, id) {
				fail(w, 404, "数据库连接不存在或无权访问")
				return
			}
		case "task":
			serverID, found := a.taskServer(id)
			if !found || !z.canServer(perm, serverID) {
				fail(w, 404, "任务不存在或无权访问")
				return
			}
		}
		ctx := context.WithValue(r.Context(), authzContextKey{}, z)
		ctx = context.WithValue(ctx, userContextKey{}, u)
		h(w, r.WithContext(ctx))
	})
}

// taskServer 返回发布任务所属服务器，用于任务接口的数据范围校验。
func (a *App) taskServer(id string) (string, bool) {
	a.store.mu.RLock()
	defer a.store.mu.RUnlock()
	for _, t := range a.store.state.Tasks {
		if t.ID == id {
			return t.ServerID, true
		}
	}
	return "", false
}

// stillAuthorized 供长连接定时复核：账号有效且仍具备对服务器的能力。
func (a *App) stillAuthorized(ctx context.Context, userID, perm, serverID string) bool {
	if a.accountState(ctx, userID) != "active" {
		return false
	}
	if isCloudMode() {
		s, err := a.store.server(serverID)
		if err != nil {
			return false
		}
		r, _ := http.NewRequestWithContext(ctx, "GET", "http://localhost/", nil)
		r.Header.Set("X-OpsDeck-Workspace", s.WorkspaceID)
		z, err := a.authzFor(r, userID)
		return err == nil && z.canServer(perm, serverID)
	}
	z, err := a.loadAuthz(ctx, userID)
	return err == nil && z.canServer(perm, serverID)
}

// ensureSuperAdminRemains 在同一写事务内、变更生效后检查仍至少保留一名有效超级管理员。
// 写事务串行执行，停用账号、解绑角色、停用角色和删除账号的并发请求无法绕过。
func ensureSuperAdminRemains(ctx context.Context, q queryer) error {
	var n int
	if err := q.QueryRowContext(ctx, `SELECT COUNT(DISTINCT ur.user_id) FROM user_roles ur
		JOIN roles r ON r.id = ur.role_id AND r.enabled = 1 AND r.system_kind = 'super'
		JOIN account_lifecycle l ON l.user_id = ur.user_id AND l.state = 'active'`).Scan(&n); err != nil {
		return err
	}
	if n == 0 {
		return httpError(400, "必须保留至少一名有效的超级管理员")
	}
	return nil
}

// collabAccountSnapshot 在协作写锁之前保存账号与权益，事务内不得再获取存储锁。
type collabAccountSnapshot struct {
	Names    map[string]string // 账号显示姓名与存在性
	Projects map[string]bool   // 套餐项目权益
}

type collabAccountSnapshotKey struct{}

// withCollabAccountSnapshot 覆盖当前请求所有候选人，审批链解析不回读订阅存储。
func (a *App) withCollabAccountSnapshot(ctx context.Context) context.Context {
	if _, ok := ctx.Value(collabAccountSnapshotKey{}).(collabAccountSnapshot); ok {
		return ctx
	}
	s := collabAccountSnapshot{Names: map[string]string{}, Projects: map[string]bool{}}
	now := a.now()
	a.store.mu.RLock()
	for _, u := range a.store.state.Users {
		s.Names[u.ID] = userDisplay(u)
		s.Projects[u.ID] = a.planProjectsLocked(u, now)
	}
	a.store.mu.RUnlock()
	return context.WithValue(ctx, collabAccountSnapshotKey{}, s)
}

// collabDisplayName 优先读取事务前快照，避免显示姓名时发生锁逆序。
func (a *App) collabDisplayName(ctx context.Context, userID string) string {
	if userID == "" {
		return ""
	}
	if s, ok := ctx.Value(collabAccountSnapshotKey{}).(collabAccountSnapshot); ok {
		if name, exists := s.Names[userID]; exists {
			return name
		}
		var name string
		_ = a.collab.db.QueryRowContext(ctx, `SELECT display_name FROM account_lifecycle WHERE user_id = ?`, userID).Scan(&name)
		if name != "" {
			return name
		}
		return "已删除账号"
	}
	return a.displayName(userID)
}
