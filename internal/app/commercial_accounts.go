//go:build commercial

// 作者：Lethe；创建日期：2026-12-20。
package app

import (
	"database/sql"
	"net/http"
	"strings"

	"golang.org/x/crypto/bcrypt"
)

// adminCommercialCreateUserHTTP 创建账号时先保持不可登录，完成订阅、个人空间及角色后再启用。
func (a *App) adminCommercialCreateUserHTTP(w http.ResponseWriter, r *http.Request) {
	actor, ok := a.requireCommercialAdmin(w, r)
	if !ok {
		return
	}
	var in struct {
		Username string `json:"username"` // 登录用户名
		Name     string `json:"name"`     // 可选姓名
		Email    string `json:"email"`    // 可选邮箱
		Password string `json:"password"` // 初始密码
		Plan     string `json:"plan"`     // 初始套餐，默认免费
		Role     string `json:"role"`     // 合法角色编码或编号
	}
	if !decode(w, r, &in) {
		return
	}
	in.Username = strings.TrimSpace(in.Username)
	in.Name = strings.TrimSpace(in.Name)
	in.Email = strings.TrimSpace(in.Email)
	in.Plan = strings.TrimSpace(in.Plan)
	in.Role = strings.TrimSpace(in.Role)
	if !usernamePattern.MatchString(in.Username) || len(in.Password) < 12 {
		fail(w, 400, "用户名需 3–40 位英文数字、下划线或短横线，密码至少 12 位")
		return
	}
	if !validPersonName(in.Name) {
		fail(w, 400, "姓名最多 40 个字符，不能包含控制字符")
		return
	}
	if in.Email != "" {
		var valid bool
		in.Email, valid = normalizeEmail(in.Email)
		if !valid {
			fail(w, 400, "邮箱格式无效")
			return
		}
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(in.Password), bcrypt.DefaultCost)
	if err != nil {
		fail(w, 400, "密码过长")
		return
	}
	if in.Plan == "" {
		in.Plan = "free"
	}
	if in.Role == "" {
		in.Role = "operator"
	}
	roleLookup := in.Role
	if mapped, exists := legacyRoleMapping[roleLookup]; exists {
		roleLookup = mapped
	}
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	z, err := a.loadAuthz(r.Context(), actor.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	if !z.Super {
		fail(w, 403, "仅超级管理员可创建账号")
		return
	}
	var roleID, kind string
	if err = a.collab.db.QueryRowContext(r.Context(), `SELECT id,system_kind FROM roles WHERE (id=? OR code=?) AND enabled=1`, roleLookup, roleLookup).Scan(&roleID, &kind); err != nil {
		if err == sql.ErrNoRows {
			fail(w, 400, "角色不存在或已停用")
		} else {
			failErr(w, err)
		}
		return
	}
	a.store.mu.Lock()
	spec, valid := a.effectivePlanSpecLocked(in.Plan)
	if !valid {
		a.store.mu.Unlock()
		fail(w, 400, "无效的套餐类型")
		return
	}
	for _, u := range a.store.state.Users {
		if strings.EqualFold(u.Username, in.Username) {
			a.store.mu.Unlock()
			fail(w, 409, "用户名已存在")
			return
		}
		if in.Email != "" && strings.EqualFold(u.Email, in.Email) {
			a.store.mu.Unlock()
			fail(w, 409, "邮箱已绑定其他账号")
			return
		}
	}
	a.store.mu.Unlock()
	u := User{ID: newID(), Username: in.Username, Name: in.Name, Email: in.Email, PasswordHash: string(hash), Role: "operator"}
	if kind == "super" {
		u.Role = "admin"
	} else if in.Role == "viewer" || in.Role == "legacy_viewer" {
		u.Role = "viewer"
	}
	now := a.now()
	err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		_, e := tx.ExecContext(r.Context(), `INSERT INTO account_lifecycle(user_id,state,display_name,operation,operation_id,updated_at) VALUES(?,'pending',?,'create',?,?)`, u.ID, userDisplay(u), newID(), ms(now))
		return e
	})
	if err != nil {
		failErr(w, err)
		return
	}
	a.store.mu.Lock()
	previous := a.store.state.Users
	a.store.state.Users = append(append([]User(nil), previous...), u)
	if a.store.state.Subscriptions == nil {
		a.store.state.Subscriptions = map[string]UserSubscription{}
	}
	sub := defaultSubscriptionFor(u, now)
	sub.Plan = spec.Code
	sub.MaxServers = spec.MaxServers
	sub.MaxDevices = spec.MaxDevices
	sub.MaxCreateOrgs = spec.MaxCreateOrgs
	sub.MaxJoinOrgs = spec.MaxJoinOrgs
	sub.MaxOrgMembers = spec.MaxOrgMembers
	sub.AIQuotaMonthly = spec.AIQuotaMonthly
	sub.Entitlements = append([]string(nil), spec.Entitlements...)
	a.store.state.Subscriptions[u.ID] = sub
	err = a.store.saveLocked()
	if err != nil {
		a.store.state.Users = previous
		delete(a.store.state.Subscriptions, u.ID)
	}
	a.store.mu.Unlock()
	if err != nil {
		failErr(w, err)
		return
	}
	if _, err = a.ensurePersonalWorkspace(u); err != nil {
		failErr(w, err)
		return
	}
	err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		if _, e := tx.ExecContext(r.Context(), `INSERT INTO user_roles(user_id,role_id,assigned_by,assigned_at) VALUES(?,?,?,?)`, u.ID, roleID, actor.ID, ms(now)); e != nil {
			return e
		}
		if _, e := tx.ExecContext(r.Context(), `UPDATE account_lifecycle SET state='active',operation=NULL,operation_id=NULL,updated_at=? WHERE user_id=?`, ms(now), u.ID); e != nil {
			return e
		}
		if e := bumpAuthzEpoch(r.Context(), tx); e != nil {
			return e
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: actor.ID, ActorName: userDisplay(actor), Action: "user.create", ResourceKind: "user", ResourceID: u.ID, After: map[string]string{"username": u.Username, "name": u.Name, "email": u.Email, "plan": sub.Plan, "role": roleID}, RequestID: requestID(r)})
	})
	if err != nil {
		failErr(w, err)
		return
	}
	u.PasswordHash = ""
	writeJSON(w, 201, u)
}
