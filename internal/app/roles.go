// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"database/sql"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

var roleCodePattern = regexp.MustCompile(`^[a-z][a-z0-9_]{1,39}$`)

// RoleDetail 是角色详情：能力、数据授权和成员数量。
type RoleDetail struct {
	ID          string      `json:"id"`          // 角色编号
	Code        string      `json:"code"`        // 唯一角色编码，创建后不可修改
	Name        string      `json:"name"`        // 角色名称
	Description string      `json:"description"` // 角色说明
	Enabled     bool        `json:"enabled"`     // 是否启用
	SystemKind  string      `json:"systemKind"`  // super、builtin、legacy、custom
	Permissions []string    `json:"permissions"` // 已授予能力
	Scopes      []roleScope `json:"scopes"`      // 数据授权
	MemberCount int         `json:"memberCount"` // 已绑定的账号数量
	Version     int64       `json:"version"`     // 乐观锁版本
	Editable    bool        `json:"editable"`    // 当前账号能否编辑（超级管理员定义不可编辑）
}

func (a *App) roleDetail(r *http.Request, z *authz, id string) (RoleDetail, error) {
	g, kind, enabled, version, err := loadRoleDefinition(r.Context(), a.collab.db, id)
	if err != nil {
		return RoleDetail{}, err
	}
	d := RoleDetail{ID: g.RoleID, Code: g.Code, Name: g.Name, Enabled: enabled, SystemKind: kind, Scopes: append([]roleScope{}, g.Scopes...), Version: version, Permissions: []string{}}
	_ = a.collab.db.QueryRowContext(r.Context(), `SELECT description FROM roles WHERE id = ?`, id).Scan(&d.Description)
	_ = a.collab.db.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM user_roles ur JOIN account_lifecycle l ON l.user_id = ur.user_id AND l.state IN ('active','disabled','pending') WHERE ur.role_id = ?`, id).Scan(&d.MemberCount)
	for code := range g.Perms {
		d.Permissions = append(d.Permissions, code)
	}
	sort.Strings(d.Permissions)
	d.Editable = kind != "super" && z.has("system.roles.manage") && z.coversRole(g)
	return d, nil
}

func (a *App) listRoles(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	// 分配角色的页面需要角色列表，因此查看或分配能力任一即可。
	if !z.has("system.roles.view") && !z.has("system.roles.assign") {
		fail(w, 403, "当前账号没有此操作权限")
		return
	}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT id FROM roles ORDER BY CASE system_kind WHEN 'super' THEN 0 WHEN 'builtin' THEN 1 WHEN 'legacy' THEN 2 ELSE 3 END, code`)
	if err != nil {
		failErr(w, err)
		return
	}
	ids := []string{}
	for rows.Next() {
		var id string
		_ = rows.Scan(&id)
		ids = append(ids, id)
	}
	rows.Close()
	out := []RoleDetail{}
	for _, id := range ids {
		d, err := a.roleDetail(r, z, id)
		if err != nil {
			failErr(w, err)
			return
		}
		out = append(out, d)
	}
	writeJSON(w, 200, out)
}

func (a *App) getRole(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "system.roles.view")
	if !ok {
		return
	}
	z, _ := a.authzFor(r, u.ID)
	d, err := a.roleDetail(r, z, r.PathValue("id"))
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, d)
}

// createRole 创建或复制角色；新建普通角色默认没有任何能力与数据授权，复制时同样受授权上限约束。
func (a *App) createRole(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "system.roles.manage")
	if !ok {
		return
	}
	var in struct {
		Code        string `json:"code"`        // 唯一角色编码，小写字母开头
		Name        string `json:"name"`        // 角色名称
		Description string `json:"description"` // 说明
		CopyFrom    string `json:"copyFrom"`    // 可选，复制来源角色编号
	}
	if !decode(w, r, &in) {
		return
	}
	in.Name, in.Description = strings.TrimSpace(in.Name), strings.TrimSpace(in.Description)
	if !roleCodePattern.MatchString(in.Code) || in.Name == "" || utf8.RuneCountInString(in.Name) > 40 || utf8.RuneCountInString(in.Description) > 200 {
		fail(w, 400, "角色编码需小写字母开头的 2–40 位字母数字下划线，名称 1–40 字，说明最多 200 字")
		return
	}
	z, _ := a.authzFor(r, u.ID)
	now := a.now()
	id := newID()
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		var n int
		_ = tx.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM roles WHERE code = ?`, in.Code).Scan(&n)
		if n > 0 {
			return httpError(409, "角色编码已存在")
		}
		if _, e := tx.ExecContext(r.Context(), `INSERT INTO roles(id, code, name, description, enabled, system_kind, created_at, updated_at, created_by) VALUES(?,?,?,?,1,'custom',?,?,?)`, id, in.Code, in.Name, in.Description, ms(now), ms(now), u.ID); e != nil {
			return e
		}
		if in.CopyFrom != "" {
			src, _, _, _, e := loadRoleDefinition(r.Context(), tx, in.CopyFrom)
			if e != nil {
				return httpError(400, "复制来源角色不存在")
			}
			if src.Super {
				return httpError(400, "超级管理员身份不可复制")
			}
			if !z.coversRole(src) {
				return httpError(403, "复制来源超出自身授权范围")
			}
			if e = writeRoleGrants(r, tx, id, src.Perms, src.Scopes); e != nil {
				return e
			}
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "role.create", ResourceKind: "role", ResourceID: id, After: in, RequestID: requestID(r)})
	})
	if err != nil {
		failErr(w, err)
		return
	}
	d, _ := a.roleDetail(r, z, id)
	writeJSON(w, 201, d)
}

func writeRoleGrants(r *http.Request, tx *sql.Tx, roleID string, perms map[string]bool, scopes []roleScope) error {
	if _, err := tx.ExecContext(r.Context(), `DELETE FROM role_permissions WHERE role_id = ?`, roleID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(r.Context(), `DELETE FROM role_scopes WHERE role_id = ?`, roleID); err != nil {
		return err
	}
	for code := range perms {
		if _, err := tx.ExecContext(r.Context(), `INSERT INTO role_permissions(role_id, permission_code) VALUES(?,?)`, roleID, code); err != nil {
			return err
		}
	}
	for _, s := range scopes {
		if _, err := tx.ExecContext(r.Context(), `INSERT INTO role_scopes(id, role_id, resource_kind, selector, item_scope, resource_id) VALUES(?,?,?,?,?,?)`, newID(), roleID, s.ResourceKind, s.Selector, nullString(s.ItemScope), nullString(s.ResourceID)); err != nil {
			return err
		}
	}
	return nil
}

// updateRole 修改名称、说明与启用状态；编码不可修改，超级管理员定义不可在普通页面编辑。
func (a *App) updateRole(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "system.roles.manage")
	if !ok {
		return
	}
	var in struct {
		Name            string `json:"name"`            // 角色名称
		Description     string `json:"description"`     // 说明
		Enabled         bool   `json:"enabled"`         // 是否启用
		ExpectedVersion int64  `json:"expectedVersion"` // 乐观锁版本
	}
	if !decode(w, r, &in) {
		return
	}
	in.Name, in.Description = strings.TrimSpace(in.Name), strings.TrimSpace(in.Description)
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 40 || utf8.RuneCountInString(in.Description) > 200 {
		fail(w, 400, "名称 1–40 字，说明最多 200 字")
		return
	}
	z, _ := a.authzFor(r, u.ID)
	id := r.PathValue("id")
	now := a.now()
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		g, kind, enabled, version, e := loadRoleDefinition(r.Context(), tx, id)
		if e != nil {
			return e
		}
		if kind == "super" {
			return httpError(403, "超级管理员身份为系统保留，不能在此编辑")
		}
		if !z.coversRole(g) {
			return httpError(403, "该角色超出自身授权范围")
		}
		if version != in.ExpectedVersion {
			return httpError(409, "角色已被他人修改，请刷新后重试")
		}
		if _, e = tx.ExecContext(r.Context(), `UPDATE roles SET name = ?, description = ?, enabled = ?, updated_at = ?, version = version + 1 WHERE id = ?`, in.Name, in.Description, in.Enabled, ms(now), id); e != nil {
			return e
		}
		if enabled != in.Enabled {
			if e = ensureSuperAdminRemains(r.Context(), tx); e != nil {
				return e
			}
			if e = bumpAuthzEpoch(r.Context(), tx); e != nil {
				return e
			}
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "role.update", ResourceKind: "role", ResourceID: id, Before: map[string]any{"name": g.Name, "enabled": enabled}, After: map[string]any{"name": in.Name, "enabled": in.Enabled}, RequestID: requestID(r)})
	})
	if err != nil {
		failErr(w, err)
		return
	}
	d, _ := a.roleDetail(r, z, id)
	writeJSON(w, 200, d)
}

// saveRolePermissions 保存能力与数据授权；自动补齐必要查看能力并返回补齐清单，不得超出授权者上限。
func (a *App) saveRolePermissions(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "system.roles.manage")
	if !ok {
		return
	}
	var in struct {
		Permissions     []string    `json:"permissions"`     // 选中的能力编码
		Scopes          []roleScope `json:"scopes"`          // 数据授权
		ExpectedVersion int64       `json:"expectedVersion"` // 乐观锁版本
	}
	if !decode(w, r, &in) {
		return
	}
	perms, added, valid := expandPermissions(in.Permissions)
	if !valid {
		fail(w, 400, "包含未注册的能力编码")
		return
	}
	if len(in.Scopes) > 200 {
		fail(w, 400, "数据授权记录过多")
		return
	}
	for i, s := range in.Scopes {
		if !validScope(s) {
			fail(w, 400, "第 "+strconv.Itoa(i+1)+" 条数据授权无效")
			return
		}
	}
	z, _ := a.authzFor(r, u.ID)
	id := r.PathValue("id")
	now := a.now()
	permSet := map[string]bool{}
	for _, code := range perms {
		permSet[code] = true
	}
	next := roleGrant{RoleID: id, Perms: permSet, Scopes: in.Scopes}
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		g, kind, _, version, e := loadRoleDefinition(r.Context(), tx, id)
		if e != nil {
			return e
		}
		if kind == "super" {
			return httpError(403, "超级管理员身份为系统保留，不能在此编辑")
		}
		if version != in.ExpectedVersion {
			return httpError(409, "角色已被他人修改，请刷新后重试")
		}
		// 编辑前后的定义都必须在授权者上限内，防止借编辑扩大或删除他人管理的授权。
		if !z.coversRole(g) || !z.coversRole(next) {
			return httpError(403, "角色授权不能超出自身授权范围")
		}
		if e = writeRoleGrants(r, tx, id, permSet, in.Scopes); e != nil {
			return e
		}
		if _, e = tx.ExecContext(r.Context(), `UPDATE roles SET updated_at = ?, version = version + 1 WHERE id = ?`, ms(now), id); e != nil {
			return e
		}
		before := []string{}
		for code := range g.Perms {
			before = append(before, code)
		}
		sort.Strings(before)
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "role.permissions", ResourceKind: "role", ResourceID: id, Before: map[string]any{"permissions": before, "scopes": g.Scopes}, After: map[string]any{"permissions": perms, "scopes": in.Scopes}, RequestID: requestID(r)}); e != nil {
			return e
		}
		return bumpAuthzEpoch(r.Context(), tx)
	})
	if err != nil {
		failErr(w, err)
		return
	}
	d, _ := a.roleDetail(r, z, id)
	writeJSON(w, 200, map[string]any{"role": d, "autoAdded": added})
}

func validScope(s roleScope) bool {
	switch s.ResourceKind {
	case "project":
		if s.Selector != "specified" && s.Selector != "joined" && s.Selector != "owned" && s.Selector != "all" {
			return false
		}
		if s.ItemScope != "self" && s.ItemScope != "self_and_subordinates" && s.ItemScope != "all" {
			return false
		}
	case "server", "database":
		if (s.Selector != "specified" && s.Selector != "all") || s.ItemScope != "" {
			return false
		}
	default:
		return false
	}
	if s.Selector == "specified" {
		return s.ResourceID != "" && len(s.ResourceID) <= 64
	}
	return s.ResourceID == ""
}

// permissionCatalogHTTP 返回能力目录、菜单目录与接口权限映射表。
func (a *App) permissionCatalogHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, "system.roles.view"); !ok {
		return
	}
	a.routeTableMu.Lock()
	routes := append([]routePermission{}, a.routeTable...)
	a.routeTableMu.Unlock()
	sort.Slice(routes, func(i, j int) bool { return routes[i].Pattern < routes[j].Pattern })
	menus, _ := a.menus(r, nil)
	writeJSON(w, 200, map[string]any{"permissions": permissionCatalog, "menus": menus, "workspaces": workspaceCatalog, "routes": routes})
}

// menus 返回应用了管理员偏好的菜单；z 不为空时仅返回其可访问且启用的菜单。
func (a *App) menus(r *http.Request, z *authz) ([]MenuItem, error) {
	prefs := map[string]MenuItem{}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT menu_code, display_name, sort_order, enabled FROM menu_preferences`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var m MenuItem
		_ = rows.Scan(&m.Code, &m.Label, &m.Order, &m.Enabled)
		prefs[m.Code] = m
	}
	rows.Close()
	out := []MenuItem{}
	for _, m := range menuCatalog {
		m.Enabled = true
		if p, ok := prefs[m.Code]; ok {
			if p.Label != "" {
				m.Label = p.Label
			}
			if p.Order != 0 {
				m.Order = p.Order
			}
			m.Enabled = p.Enabled
		}
		if z != nil && (!m.Enabled || !z.has(m.Perm)) {
			continue
		}
		out = append(out, m)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Workspace != out[j].Workspace {
			return workspaceIndex(out[i].Workspace) < workspaceIndex(out[j].Workspace)
		}
		return out[i].Order < out[j].Order
	})
	return out, nil
}

func workspaceIndex(code string) int {
	for i, w := range workspaceCatalog {
		if w.Code == code {
			return i
		}
	}
	return len(workspaceCatalog)
}

// saveMenuPreferences 只允许调整已注册菜单的名称、顺序与显示。
func (a *App) saveMenuPreferences(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "system.roles.manage")
	if !ok {
		return
	}
	var in struct {
		Items []struct {
			Code    string `json:"code"`    // 注册菜单编码
			Label   string `json:"label"`   // 显示名称
			Order   int    `json:"order"`   // 排序
			Enabled bool   `json:"enabled"` // 是否显示
		} `json:"items"`
	}
	if !decode(w, r, &in) {
		return
	}
	known := map[string]bool{}
	for _, m := range menuCatalog {
		known[m.Code] = true
	}
	now := a.now()
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		for _, item := range in.Items {
			label := strings.TrimSpace(item.Label)
			if !known[item.Code] || utf8.RuneCountInString(label) > 20 || item.Order < 0 || item.Order > 10000 {
				return httpError(400, "菜单配置无效")
			}
			// 系统管理入口中的角色权限页面不可隐藏，避免管理员把自己锁在外面。
			if item.Code == "roles" && !item.Enabled {
				return httpError(400, "角色权限菜单不能隐藏")
			}
			if _, e := tx.ExecContext(r.Context(), `INSERT INTO menu_preferences(menu_code, display_name, sort_order, enabled, updated_by, updated_at) VALUES(?,?,?,?,?,?)
				ON CONFLICT(menu_code) DO UPDATE SET display_name = excluded.display_name, sort_order = excluded.sort_order, enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
				item.Code, label, item.Order, item.Enabled, u.ID, ms(now)); e != nil {
				return e
			}
		}
		if e := writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "menu.preferences", ResourceKind: "menu", After: in.Items, RequestID: requestID(r)}); e != nil {
			return e
		}
		return bumpAuthzEpoch(r.Context(), tx)
	})
	if err != nil {
		failErr(w, err)
		return
	}
	menus, _ := a.menus(r, nil)
	writeJSON(w, 200, menus)
}

// MyAuthorization 是当前账号的授权摘要，不返回他人授权或机密。
type MyAuthorization struct {
	User              UserOption            `json:"user"`              // 当前账号
	Roles             []RoleBrief           `json:"roles"`             // 有效角色
	Super             bool                  `json:"super"`             // 是否超级管理员
	Permissions       []string              `json:"permissions"`       // 具备的能力（不含数据范围）
	Workspaces        []NavigationWorkspace `json:"workspaces"`        // 可访问的顶部工作区
	Menus             []MenuItem            `json:"menus"`             // 可访问菜单
	PermissionVersion string                `json:"permissionVersion"` // 权限版本标识，变化时前端刷新菜单与缓存
	ServerScope       string                `json:"serverScope"`       // 服务器可访问摘要：all、partial、none
}

func (a *App) myAuthorization(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	out := MyAuthorization{User: UserOption{ID: u.ID, Username: u.Username, Name: userDisplay(u)}, Super: z.Super, Roles: []RoleBrief{}, Permissions: []string{}}
	for _, g := range z.Grants {
		out.Roles = append(out.Roles, RoleBrief{ID: g.RoleID, Code: g.Code, Name: g.Name, Enabled: true})
	}
	for _, perm := range permissionCatalog {
		if z.has(perm.Code) {
			out.Permissions = append(out.Permissions, perm.Code)
		}
	}
	menus, err := a.menus(r, z)
	if err != nil {
		failErr(w, err)
		return
	}
	out.Menus = menus
	seen := map[string]bool{}
	for _, m := range menus {
		seen[m.Workspace] = true
	}
	for _, ws := range workspaceCatalog {
		if seen[ws.Code] {
			out.Workspaces = append(out.Workspaces, ws)
		}
	}
	if out.Workspaces == nil {
		out.Workspaces = []NavigationWorkspace{}
	}
	out.PermissionVersion = a.permissionVersion(r, u.ID, z)
	out.ServerScope = "none"
	if z.canAllResources("server", "server.view") {
		out.ServerScope = "all"
	} else if z.has("server.view") {
		out.ServerScope = "partial"
	}
	writeJSON(w, 200, out)
}

// permissionVersion 组合全局权限版本、账号权限版本与套餐项目权益位，作为前端缓存失效标识。
func (a *App) permissionVersion(r *http.Request, userID string, z *authz) string {
	var own int64
	_ = a.collab.db.QueryRowContext(r.Context(), `SELECT permission_version FROM account_lifecycle WHERE user_id = ?`, userID).Scan(&own)
	return strconv.FormatInt(z.Epoch, 10) + "." + strconv.FormatInt(own, 10) + a.planProjectVersionSuffix(r.Context(), userID)
}
