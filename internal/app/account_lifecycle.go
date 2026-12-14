// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"
)

var usernamePattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{3,40}$`)

// RoleBrief 是用户列表中展示的角色摘要。
type RoleBrief struct {
	ID         string `json:"id"`         // 角色编号
	Code       string `json:"code"`       // 角色编码
	Name       string `json:"name"`       // 角色名称
	SystemKind string `json:"systemKind"` // 角色类型
	Enabled    bool   `json:"enabled"`    // 角色是否启用
}

// UserAccount 是用户管理接口返回的账号信息，不含密码哈希。
type UserAccount struct {
	ID         string      `json:"id"`                   // 用户编号
	Username   string      `json:"username"`             // 登录用户名
	Name       string      `json:"name,omitempty"`       // 姓名
	State      string      `json:"state"`                // 生命周期状态
	Roles      []RoleBrief `json:"roles"`                // 已绑定角色
	ManagerID  string      `json:"managerId,omitempty"`  // 全局直属上级
	LegacyRole string      `json:"legacyRole,omitempty"` // 迁移前旧角色，仅供追溯
	Operation  string      `json:"operation,omitempty"`  // 未完成的跨存储操作
}

// userRolesMap 读取全部用户的角色绑定。
func (a *App) userRolesMap(ctx context.Context, q queryer) (map[string][]RoleBrief, error) {
	rows, err := q.QueryContext(ctx, `SELECT ur.user_id, r.id, r.code, r.name, r.system_kind, r.enabled FROM user_roles ur JOIN roles r ON r.id = ur.role_id ORDER BY r.code`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string][]RoleBrief{}
	for rows.Next() {
		var uid string
		var b RoleBrief
		if err = rows.Scan(&uid, &b.ID, &b.Code, &b.Name, &b.SystemKind, &b.Enabled); err != nil {
			return nil, err
		}
		out[uid] = append(out[uid], b)
	}
	return out, rows.Err()
}

// listUsers 返回账号及其角色、生命周期状态。
func (a *App) listUsers(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, "system.users.view"); !ok {
		return
	}
	roles, err := a.userRolesMap(r.Context(), a.collab.db)
	if err != nil {
		failErr(w, err)
		return
	}
	type life struct{ state, legacy, op, manager string }
	lives := map[string]life{}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT l.user_id, l.state, l.legacy_role, COALESCE(l.operation,''), COALESCE(rr.manager_id,'') FROM account_lifecycle l LEFT JOIN reporting_relations rr ON rr.user_id = l.user_id`)
	if err != nil {
		failErr(w, err)
		return
	}
	for rows.Next() {
		var id string
		var l life
		if err = rows.Scan(&id, &l.state, &l.legacy, &l.op, &l.manager); err != nil {
			rows.Close()
			failErr(w, err)
			return
		}
		lives[id] = l
	}
	rows.Close()
	a.store.mu.Lock()
	users := append([]User(nil), a.store.state.Users...)
	a.store.mu.Unlock()
	out := []UserAccount{}
	for _, u := range users {
		l := lives[u.ID]
		state := l.state
		if state == "" {
			state = "unmigrated"
		}
		out = append(out, UserAccount{ID: u.ID, Username: u.Username, Name: u.Name, State: state, Roles: append([]RoleBrief{}, roles[u.ID]...), ManagerID: l.manager, LegacyRole: l.legacy, Operation: l.op})
	}
	writeJSON(w, 200, out)
}

// UserOption 是项目成员、审批人等下拉选择使用的最小账号信息，仅包含有效账号。
type UserOption struct {
	ID       string `json:"id"`       // 用户编号
	Username string `json:"username"` // 登录用户名
	Name     string `json:"name"`     // 显示姓名
}

// listUserOptions 供项目成员、负责人选择；仅返回有效账号的姓名，不暴露角色与状态细节。
func (a *App) listUserOptions(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil || !(z.has("project.create") || z.has("project.members.manage") || z.has("work.assign") || z.has("system.relations.view") || z.has("system.users.view") || z.has("notification.manage")) {
		fail(w, 403, "当前账号没有此操作权限")
		return
	}
	active := map[string]bool{}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT user_id FROM account_lifecycle WHERE state = 'active'`)
	if err != nil {
		failErr(w, err)
		return
	}
	for rows.Next() {
		var id string
		_ = rows.Scan(&id)
		active[id] = true
	}
	rows.Close()
	a.store.mu.Lock()
	out := []UserOption{}
	for _, x := range a.store.state.Users {
		if active[x.ID] {
			out = append(out, UserOption{ID: x.ID, Username: x.Username, Name: userDisplay(x)})
		}
	}
	a.store.mu.Unlock()
	sort.Slice(out, func(i, j int) bool { return out[i].Username < out[j].Username })
	writeJSON(w, 200, out)
}

// scopeCovers 判断授权者的一条授权记录是否覆盖目标记录（不得超出授权上限）。
func scopeCovers(outer, inner roleScope) bool {
	if outer.ResourceKind != inner.ResourceKind {
		return false
	}
	if outer.Selector != "all" && (outer.Selector != inner.Selector || (outer.Selector == "specified" && outer.ResourceID != inner.ResourceID)) {
		return false
	}
	if outer.ResourceKind != "project" {
		return true
	}
	rank := map[string]int{"self": 1, "": 1, "self_and_subordinates": 2, "all": 3}
	return rank[outer.ItemScope] >= rank[inner.ItemScope]
}

// coversRole 判断授权者能否授予/编辑该角色：每个能力与对应数据授权都必须在授权者同一角色内具备。
func (z *authz) coversRole(role roleGrant) bool {
	if z.Super {
		return true
	}
	if role.Super {
		return false
	}
	for perm := range role.Perms {
		kind := permissionIndex[perm].Scope
		if kind == "" {
			if !z.has(perm) {
				return false
			}
			continue
		}
		for _, rs := range role.Scopes {
			if rs.ResourceKind != kind {
				continue
			}
			covered := false
			for _, g := range z.Grants {
				if !g.Perms[perm] {
					continue
				}
				for _, s := range g.Scopes {
					if scopeCovers(s, rs) {
						covered = true
					}
				}
			}
			if !covered {
				return false
			}
		}
		if !z.has(perm) {
			return false
		}
	}
	return true
}

// loadRoleDefinition 读取角色定义（含能力与数据授权）。
func loadRoleDefinition(ctx context.Context, q queryer, roleID string) (roleGrant, string, bool, int64, error) {
	var g roleGrant
	var kind string
	var enabled bool
	var version int64
	err := q.QueryRowContext(ctx, `SELECT id, code, name, system_kind, enabled, version FROM roles WHERE id = ?`, roleID).Scan(&g.RoleID, &g.Code, &g.Name, &kind, &enabled, &version)
	if err != nil {
		return g, "", false, 0, err
	}
	g.Super = kind == "super"
	g.Perms = map[string]bool{}
	rows, err := q.QueryContext(ctx, `SELECT permission_code FROM role_permissions WHERE role_id = ?`, roleID)
	if err != nil {
		return g, kind, enabled, version, err
	}
	for rows.Next() {
		var code string
		_ = rows.Scan(&code)
		g.Perms[code] = true
	}
	rows.Close()
	rows, err = q.QueryContext(ctx, `SELECT id, resource_kind, selector, COALESCE(item_scope,''), COALESCE(resource_id,'') FROM role_scopes WHERE role_id = ? ORDER BY resource_kind, selector`, roleID)
	if err != nil {
		return g, kind, enabled, version, err
	}
	defer rows.Close()
	for rows.Next() {
		var s roleScope
		_ = rows.Scan(&s.ID, &s.ResourceKind, &s.Selector, &s.ItemScope, &s.ResourceID)
		g.Scopes = append(g.Scopes, s)
	}
	return g, kind, enabled, version, rows.Err()
}

// handoverBlockers 列出停用或删除账号前必须移交的业务，返回空切片表示可以继续。
func handoverBlockers(ctx context.Context, q queryer, userID string) ([]string, error) {
	checks := []struct{ label, sql string }{
		{"负责的未归档项目", `SELECT COUNT(*) FROM projects WHERE owner_id = ? AND archived_at IS NULL`},
		{"担任兜底审批人的未归档项目", `SELECT COUNT(*) FROM projects WHERE fallback_approver_id = ? AND archived_at IS NULL`},
		{"负责的未完成工作项", `SELECT COUNT(*) FROM work_items WHERE assignee_id = ? AND status NOT IN ('done','cancelled')`},
		{"作为审批人的未完成工作项", `SELECT COUNT(*) FROM work_items WHERE approver_id = ? AND status NOT IN ('done','cancelled')`},
		{"待处理的改期审批", `SELECT COUNT(*) FROM deadline_requests WHERE approver_id = ? AND status = 'pending'`},
		{"待处理的验收", `SELECT COUNT(*) FROM work_acceptances WHERE approver_id = ? AND status = 'pending'`},
	}
	out := []string{}
	for _, c := range checks {
		var n int
		if err := q.QueryRowContext(ctx, c.sql, userID).Scan(&n); err != nil {
			return nil, err
		}
		if n > 0 {
			out = append(out, fmt.Sprintf("%s %d 项", c.label, n))
		}
	}
	return out, nil
}

// assignRolesTx 在事务内替换用户角色并做授权上限、超级管理员专属权限与最后一名管理员校验。
func (a *App) assignRolesTx(ctx context.Context, tx *sql.Tx, z *authz, actor User, userID string, roleIDs []string, now time.Time, reqID string) error {
	unique := map[string]bool{}
	for _, id := range roleIDs {
		unique[id] = true
	}
	current := map[string]bool{}
	rows, err := tx.QueryContext(ctx, `SELECT role_id FROM user_roles WHERE user_id = ?`, userID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id string
		_ = rows.Scan(&id)
		current[id] = true
	}
	rows.Close()
	changed := []string{}
	for id := range unique {
		if !current[id] {
			changed = append(changed, id)
		}
	}
	for id := range current {
		if !unique[id] {
			changed = append(changed, id)
		}
	}
	// 新增与撤销的每个角色都必须在授权者可管理范围内；超级管理员身份需要专属权限。
	for _, id := range changed {
		role, _, _, _, err := loadRoleDefinition(ctx, tx, id)
		if errors.Is(err, sql.ErrNoRows) {
			return httpError(400, "角色不存在")
		}
		if err != nil {
			return err
		}
		if role.Super && !z.has("system.superadmin.assign") {
			return httpError(403, "授予或撤销超级管理员需要专属权限")
		}
		if !role.Super && !z.coversRole(role) {
			return httpError(403, "不能分配或撤销超出自身授权范围的角色："+role.Name)
		}
	}
	if len(changed) == 0 {
		return nil
	}
	if _, err = tx.ExecContext(ctx, `DELETE FROM user_roles WHERE user_id = ?`, userID); err != nil {
		return err
	}
	for id := range unique {
		if _, err = tx.ExecContext(ctx, `INSERT INTO user_roles(user_id, role_id, assigned_by, assigned_at) VALUES(?,?,?,?)`, userID, id, actor.ID, ms(now)); err != nil {
			return err
		}
	}
	if err = ensureSuperAdminRemains(ctx, tx); err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE account_lifecycle SET permission_version = permission_version + 1, updated_at = ? WHERE user_id = ?`, ms(now), userID); err != nil {
		return err
	}
	before := []string{}
	for id := range current {
		before = append(before, id)
	}
	after := []string{}
	for id := range unique {
		after = append(after, id)
	}
	sort.Strings(before)
	sort.Strings(after)
	if err = writeAudit(ctx, tx, now, auditEntry{ActorID: actor.ID, ActorName: userDisplay(actor), Action: "user.roles.assign", ResourceKind: "user", ResourceID: userID, Before: before, After: after, RequestID: reqID}); err != nil {
		return err
	}
	return bumpAuthzEpoch(ctx, tx)
}

// saveUser 创建账号：先写入不可登录的创建记录，再写旧用户，最后绑定角色并启用；中途失败可恢复。
func (a *App) saveUser(w http.ResponseWriter, r *http.Request) {
	actor, ok := a.require(w, r, "system.users.manage")
	if !ok {
		return
	}
	var in struct {
		Name     string   `json:"name"`     // 可选姓名
		Username string   `json:"username"` // 登录用户名
		Password string   `json:"password"` // 初始密码，至少 12 位
		RoleIDs  []string `json:"roleIds"`  // 绑定角色编号
		Role     string   `json:"role"`     // 旧字段，已停止支持，非空时拒绝
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Role != "" {
		fail(w, 400, "旧角色字段已停用，请通过 roleIds 分配角色")
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if !validPersonName(in.Name) {
		fail(w, 400, "姓名最多 40 个字符，不能包含控制字符")
		return
	}
	if !usernamePattern.MatchString(in.Username) || len(in.Password) < 12 {
		fail(w, 400, "用户名需 3–40 位英文数字、下划线或短横线，密码至少 12 位")
		return
	}
	z, err := a.authzFor(r, actor.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	if len(in.RoleIDs) > 0 && !z.has("system.roles.assign") && !z.has("system.superadmin.assign") {
		fail(w, 403, "当前账号没有分配角色的权限")
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
	if err != nil {
		fail(w, 400, "密码过长")
		return
	}
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	a.store.mu.Lock()
	for _, x := range a.store.state.Users {
		if x.Username == in.Username {
			a.store.mu.Unlock()
			fail(w, 409, "用户名已存在")
			return
		}
	}
	a.store.mu.Unlock()
	now := a.now()
	u := User{ID: newID(), Username: in.Username, Name: in.Name, PasswordHash: string(hash)}
	opID := newID()
	reqID := requestID(r)
	// 第一步：不可登录的创建记录。
	if err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		_, e := tx.ExecContext(r.Context(), `INSERT INTO account_lifecycle(user_id, state, display_name, operation_id, operation, updated_at) VALUES(?, 'pending', ?, ?, 'create', ?)`, u.ID, userDisplay(u), opID, ms(now))
		return e
	}); err != nil {
		failErr(w, err)
		return
	}
	// 第二步：写入旧用户存储。
	a.store.mu.Lock()
	a.store.state.Users = append(a.store.state.Users, u)
	if err = a.store.saveLocked(); err != nil {
		a.store.state.Users = a.store.state.Users[:len(a.store.state.Users)-1]
	}
	a.store.mu.Unlock()
	if err != nil {
		_ = a.collab.write(context.Background(), func(tx *sql.Tx) error {
			_, e := tx.ExecContext(context.Background(), `UPDATE account_lifecycle SET state = 'failed', updated_at = ? WHERE user_id = ?`, ms(now), u.ID)
			return e
		})
		fail(w, 500, "用户保存失败")
		return
	}
	// 第三步：绑定角色并启用。失败时账号保持不可登录的待修复状态，可再次分配角色完成。
	err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		if _, e := tx.ExecContext(r.Context(), `UPDATE account_lifecycle SET state = 'active', operation = NULL, operation_id = NULL, updated_at = ? WHERE user_id = ?`, ms(now), u.ID); e != nil {
			return e
		}
		if e := a.assignRolesTx(r.Context(), tx, z, actor, u.ID, in.RoleIDs, now, reqID); e != nil {
			return e
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: actor.ID, ActorName: userDisplay(actor), Action: "user.create", ResourceKind: "user", ResourceID: u.ID, After: map[string]string{"username": u.Username, "name": u.Name}, RequestID: reqID})
	})
	if err != nil {
		var se *statusError
		if errors.As(err, &se) {
			// 角色校验失败：撤回刚写入的旧用户，避免留下无受控授权的账号。
			a.store.mu.Lock()
			for i, x := range a.store.state.Users {
				if x.ID == u.ID {
					a.store.state.Users = append(append([]User(nil), a.store.state.Users[:i]...), a.store.state.Users[i+1:]...)
					break
				}
			}
			saveErr := a.store.saveLocked()
			a.store.mu.Unlock()
			if saveErr == nil {
				_ = a.collab.write(context.Background(), func(tx *sql.Tx) error {
					_, e := tx.ExecContext(context.Background(), `UPDATE account_lifecycle SET state = 'failed', operation = NULL, updated_at = ? WHERE user_id = ?`, ms(now), u.ID)
					return e
				})
			}
		}
		failErr(w, err)
		return
	}
	writeJSON(w, 201, UserAccount{ID: u.ID, Username: u.Username, Name: u.Name, State: "active"})
}

// updateUser 修改用户名、姓名与密码；角色通过专用接口分配，旧 role 字段明确拒绝。
func (a *App) updateUser(w http.ResponseWriter, r *http.Request) {
	actor, ok := a.require(w, r, "system.users.manage")
	if !ok {
		return
	}
	var in struct {
		Name     string `json:"name"`     // 可选姓名，最多四十个字符
		Username string `json:"username"` // 修改后的登录用户名
		Password string `json:"password"` // 新密码；留空表示保留原密码
		Role     string `json:"role"`     // 旧字段，已停止支持
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Role != "" {
		fail(w, 400, "旧角色字段已停用，请通过角色分配接口修改角色")
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if !validPersonName(in.Name) {
		fail(w, 400, "姓名最多 40 个字符，不能包含控制字符")
		return
	}
	if !usernamePattern.MatchString(in.Username) || (in.Password != "" && len(in.Password) < 12) {
		fail(w, 400, "用户名需 3–40 位英文数字、下划线或短横线，新密码至少 12 位")
		return
	}
	var hash []byte
	if in.Password != "" {
		var err error
		if hash, err = bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost); err != nil {
			fail(w, 400, "密码过长")
			return
		}
	}
	id := r.PathValue("id")
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	a.store.mu.Lock()
	index := -1
	for i, x := range a.store.state.Users {
		if x.ID == id {
			index = i
		} else if x.Username == in.Username {
			a.store.mu.Unlock()
			fail(w, 409, "用户名已存在")
			return
		}
	}
	if index < 0 {
		a.store.mu.Unlock()
		fail(w, 404, "账号不存在")
		return
	}
	previous := a.store.state.Users
	next := append([]User(nil), previous...)
	updated := next[index]
	updated.Username, updated.Name = in.Username, in.Name
	if len(hash) > 0 {
		updated.PasswordHash = string(hash)
	}
	next[index] = updated
	a.store.state.Users = next
	if a.store.saveLocked() != nil {
		a.store.state.Users = previous
		a.store.mu.Unlock()
		fail(w, 500, "账号保存失败")
		return
	}
	a.store.mu.Unlock()
	if len(hash) > 0 {
		a.revokeSessions(id)
	}
	now := a.now()
	_ = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		if _, e := tx.ExecContext(r.Context(), `UPDATE account_lifecycle SET display_name = ?, updated_at = ? WHERE user_id = ?`, userDisplay(updated), ms(now), id); e != nil {
			return e
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: actor.ID, ActorName: userDisplay(actor), Action: "user.update", ResourceKind: "user", ResourceID: id, After: map[string]any{"username": updated.Username, "name": updated.Name, "passwordReset": len(hash) > 0}, RequestID: requestID(r)})
	})
	writeJSON(w, 200, map[string]any{"user": UserAccount{ID: updated.ID, Username: updated.Username, Name: updated.Name}})
}

// revokeSessions 撤销账号全部登录会话。
func (a *App) revokeSessions(userID string) {
	a.mu.Lock()
	for token, s := range a.sessions {
		if s.User.ID == userID {
			delete(a.sessions, token)
		}
	}
	a.persistSessionsLocked("撤销账号会话")
	a.mu.Unlock()
}

// assignUserRoles 为用户分配角色；待修复的创建中账号在此完成启用。
func (a *App) assignUserRoles(w http.ResponseWriter, r *http.Request) {
	actor, ok := a.require(w, r, "")
	if !ok {
		return
	}
	z, err := a.authzFor(r, actor.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	if !z.has("system.roles.assign") && !z.has("system.superadmin.assign") {
		fail(w, 403, "当前账号没有分配角色的权限")
		return
	}
	var in struct {
		RoleIDs []string `json:"roleIds"` // 完整的角色编号集合
	}
	if !decode(w, r, &in) {
		return
	}
	id := r.PathValue("id")
	if !a.userExists(id) {
		fail(w, 404, "账号不存在")
		return
	}
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	now := a.now()
	err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		var state string
		if e := tx.QueryRowContext(r.Context(), `SELECT state FROM account_lifecycle WHERE user_id = ?`, id).Scan(&state); e != nil {
			return httpError(409, "账号尚未完成迁移，请重启服务完成导入后再分配")
		}
		if state == "pending" {
			if _, e := tx.ExecContext(r.Context(), `UPDATE account_lifecycle SET state = 'active', operation = NULL, operation_id = NULL, updated_at = ? WHERE user_id = ?`, ms(now), id); e != nil {
				return e
			}
		} else if state != "active" && state != "disabled" {
			return httpError(409, "账号当前状态不能分配角色")
		}
		return a.assignRolesTx(r.Context(), tx, z, actor, id, in.RoleIDs, now, requestID(r))
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (a *App) userExists(id string) bool {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	for _, x := range a.store.state.Users {
		if x.ID == id {
			return true
		}
	}
	return false
}

// setUserEnabled 停用或启用账号；停用前必须完成业务移交并保留至少一名超级管理员。
func (a *App) setUserEnabled(w http.ResponseWriter, r *http.Request, enable bool) {
	actor, ok := a.require(w, r, "system.users.manage")
	if !ok {
		return
	}
	id := r.PathValue("id")
	if !enable && id == actor.ID {
		fail(w, 400, "不能停用当前登录账号")
		return
	}
	if !a.userExists(id) {
		fail(w, 404, "账号不存在")
		return
	}
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	now := a.now()
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		var state string
		if e := tx.QueryRowContext(r.Context(), `SELECT state FROM account_lifecycle WHERE user_id = ?`, id).Scan(&state); e != nil {
			return httpError(409, "账号尚未迁移")
		}
		target := "disabled"
		if enable {
			if state != "disabled" {
				return httpError(409, "只有已停用账号可以启用")
			}
			target = "active"
		} else {
			if state != "active" {
				return httpError(409, "账号当前不是有效状态")
			}
			blockers, e := handoverBlockers(r.Context(), tx, id)
			if e != nil {
				return e
			}
			if len(blockers) > 0 {
				return httpError(409, "停用前请先移交："+strings.Join(blockers, "；"))
			}
		}
		if _, e := tx.ExecContext(r.Context(), `UPDATE account_lifecycle SET state = ?, permission_version = permission_version + 1, updated_at = ? WHERE user_id = ?`, target, ms(now), id); e != nil {
			return e
		}
		if !enable {
			if e := ensureSuperAdminRemains(r.Context(), tx); e != nil {
				return e
			}
			// 停用后个人外部渠道绑定同步停用，未发送的投递作废。
			if _, e := tx.ExecContext(r.Context(), `UPDATE notification_bindings SET enabled = 0, updated_at = ? WHERE user_id = ?`, ms(now), id); e != nil {
				return e
			}
			if _, e := tx.ExecContext(r.Context(), `UPDATE notification_deliveries SET status = 'void', last_error = '收件人已停用', updated_at = ? WHERE recipient_id = ? AND status IN ('pending','sending')`, ms(now), id); e != nil {
				return e
			}
		}
		if e := writeAudit(r.Context(), tx, now, auditEntry{ActorID: actor.ID, ActorName: userDisplay(actor), Action: map[bool]string{true: "user.enable", false: "user.disable"}[enable], ResourceKind: "user", ResourceID: id, Before: state, After: target, RequestID: requestID(r)}); e != nil {
			return e
		}
		return bumpAuthzEpoch(r.Context(), tx)
	})
	if err != nil {
		failErr(w, err)
		return
	}
	if !enable {
		a.revokeSessions(id)
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (a *App) disableUser(w http.ResponseWriter, r *http.Request) { a.setUserEnabled(w, r, false) }
func (a *App) enableUser(w http.ResponseWriter, r *http.Request)  { a.setUserEnabled(w, r, true) }

// deleteUser 删除账号：先持久化“删除中”阻止新操作并撤销会话，再删除旧用户，最后清理角色；保留历史快照。
func (a *App) deleteUser(w http.ResponseWriter, r *http.Request) {
	actor, ok := a.require(w, r, "system.users.manage")
	if !ok {
		return
	}
	id := r.PathValue("id")
	if id == actor.ID {
		fail(w, 400, "不能删除当前登录账号")
		return
	}
	if !a.userExists(id) {
		fail(w, 404, "账号不存在")
		return
	}
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	now := a.now()
	reqID := requestID(r)
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		var state string
		if e := tx.QueryRowContext(r.Context(), `SELECT state FROM account_lifecycle WHERE user_id = ?`, id).Scan(&state); e != nil {
			// 未迁移账号补一条记录再删除，避免遗留可登录状态。
			if _, e = tx.ExecContext(r.Context(), `INSERT INTO account_lifecycle(user_id, state, updated_at) VALUES(?, 'disabled', ?)`, id, ms(now)); e != nil {
				return e
			}
			state = "disabled"
		}
		if state == "deleted" || state == "deleting" {
			return httpError(409, "账号正在删除或已删除")
		}
		blockers, e := handoverBlockers(r.Context(), tx, id)
		if e != nil {
			return e
		}
		if len(blockers) > 0 {
			return httpError(409, "删除前请先移交："+strings.Join(blockers, "；"))
		}
		if _, e = tx.ExecContext(r.Context(), `UPDATE account_lifecycle SET state = 'deleting', operation = 'delete', operation_id = ?, permission_version = permission_version + 1, updated_at = ? WHERE user_id = ?`, newID(), ms(now), id); e != nil {
			return e
		}
		if e = ensureSuperAdminRemains(r.Context(), tx); e != nil {
			return e
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: actor.ID, ActorName: userDisplay(actor), Action: "user.delete", ResourceKind: "user", ResourceID: id, Before: state, RequestID: reqID})
	})
	if err != nil {
		failErr(w, err)
		return
	}
	a.revokeSessions(id)
	if err = a.finishUserDeletion(r.Context(), id); err != nil {
		// 安全停用已经生效；旧用户清理失败时由启动恢复继续，管理员可在列表中看到“删除中”。
		log.Printf("删除账号 %s 的后续清理未完成，将在启动时恢复：%v", id, err)
		fail(w, 500, "账号已停用，但删除清理未完成，系统将在重启时继续")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// finishUserDeletion 完成删除中账号的旧存储清理与角色解绑，可重复执行。
func (a *App) finishUserDeletion(ctx context.Context, id string) error {
	a.store.mu.Lock()
	previous := a.store.state.Users
	next := []User{}
	removed := false
	for _, x := range previous {
		if x.ID == id {
			removed = true
			continue
		}
		next = append(next, x)
	}
	if removed {
		a.store.state.Users = next
		if err := a.store.saveLocked(); err != nil {
			a.store.state.Users = previous
			a.store.mu.Unlock()
			return err
		}
	}
	a.store.mu.Unlock()
	now := a.now()
	return a.collab.write(ctx, func(tx *sql.Tx) error {
		stmts := []string{
			`DELETE FROM user_roles WHERE user_id = ?`,
			`DELETE FROM reporting_relations WHERE user_id = ? OR manager_id = ?`,
			`UPDATE project_members SET left_at = ? WHERE user_id = ? AND left_at IS NULL`,
			`UPDATE project_members SET manager_id = NULL WHERE manager_id = ?`,
			`UPDATE notification_bindings SET enabled = 0, updated_at = ? WHERE user_id = ?`,
			`UPDATE notification_deliveries SET status = 'void', last_error = '收件人已删除', updated_at = ? WHERE recipient_id = ? AND status IN ('pending','sending')`,
			`UPDATE account_lifecycle SET state = 'deleted', operation = NULL, operation_id = NULL, updated_at = ? WHERE user_id = ?`,
		}
		args := [][]any{{id}, {id, id}, {ms(now), id}, {id}, {ms(now), id}, {ms(now), id}, {ms(now), id}}
		for i, s := range stmts {
			if _, err := tx.ExecContext(ctx, s, args[i]...); err != nil {
				return err
			}
		}
		return bumpAuthzEpoch(ctx, tx)
	})
}

// recoverAccountOperations 在启动时恢复未完成的跨存储账号操作。
func (a *App) recoverAccountOperations() error {
	ctx := context.Background()
	rows, err := a.collab.db.QueryContext(ctx, `SELECT user_id, state, COALESCE(operation,'') FROM account_lifecycle WHERE state IN ('pending','deleting')`)
	if err != nil {
		return err
	}
	type item struct{ id, state, op string }
	items := []item{}
	for rows.Next() {
		var x item
		_ = rows.Scan(&x.id, &x.state, &x.op)
		items = append(items, x)
	}
	rows.Close()
	for _, x := range items {
		if x.state == "deleting" {
			if err = a.finishUserDeletion(ctx, x.id); err != nil {
				log.Printf("恢复账号 %s 删除清理失败：%v", x.id, err)
			}
			continue
		}
		// 创建中断：旧用户不存在时标记失败；存在时保持不可登录，等待管理员分配角色完成启用。
		if !a.userExists(x.id) {
			now := a.now()
			_ = a.collab.write(ctx, func(tx *sql.Tx) error {
				_, e := tx.ExecContext(ctx, `UPDATE account_lifecycle SET state = 'failed', operation = NULL, updated_at = ? WHERE user_id = ?`, ms(now), x.id)
				return e
			})
		}
	}
	return nil
}

// changeOwnPassword 允许任何有效账号修改自己的密码，不依赖系统管理权限。
func (a *App) changeOwnPassword(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		OldPassword string `json:"oldPassword"` // 当前密码
		NewPassword string `json:"newPassword"` // 新密码，至少 12 位
	}
	if !decode(w, r, &in) {
		return
	}
	if len(in.NewPassword) < 12 {
		fail(w, 400, "新密码至少 12 位")
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(in.NewPassword), bcrypt.DefaultCost)
	if err != nil {
		fail(w, 400, "密码过长")
		return
	}
	a.store.mu.Lock()
	index := -1
	for i, x := range a.store.state.Users {
		if x.ID == u.ID {
			index = i
		}
	}
	if index < 0 || bcrypt.CompareHashAndPassword([]byte(a.store.state.Users[index].PasswordHash), []byte(in.OldPassword)) != nil {
		a.store.mu.Unlock()
		fail(w, 400, "当前密码不正确")
		return
	}
	previous := a.store.state.Users
	next := append([]User(nil), previous...)
	next[index].PasswordHash = string(hash)
	a.store.state.Users = next
	if a.store.saveLocked() != nil {
		a.store.state.Users = previous
		a.store.mu.Unlock()
		fail(w, 500, "密码保存失败")
		return
	}
	a.store.mu.Unlock()
	a.revokeSessions(u.ID)
	writeJSON(w, 200, map[string]bool{"ok": true})
}
