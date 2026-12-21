// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"database/sql"
	"net/http"
	"sort"
)

// relationGraph 是全局直属上级与项目内上级共同形成的汇报关系。
type relationGraph struct {
	global  map[string]string            // 用户 → 全局直属上级
	project map[string]map[string]string // 项目 → 成员 → 项目内上级（覆盖全局）
	members map[string]map[string]bool   // 项目 → 有效成员集合
}

func loadRelationGraph(ctx context.Context, q queryer) (*relationGraph, error) {
	g := &relationGraph{global: map[string]string{}, project: map[string]map[string]string{}, members: map[string]map[string]bool{}}
	rows, err := q.QueryContext(ctx, `SELECT user_id, manager_id FROM reporting_relations`)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var u, m string
		_ = rows.Scan(&u, &m)
		g.global[u] = m
	}
	rows.Close()
	rows, err = q.QueryContext(ctx, `SELECT project_id, user_id, COALESCE(manager_id,'') FROM project_members WHERE left_at IS NULL`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var p, u, m string
		_ = rows.Scan(&p, &u, &m)
		if g.members[p] == nil {
			g.members[p] = map[string]bool{}
			g.project[p] = map[string]string{}
		}
		g.members[p][u] = true
		if m != "" {
			g.project[p][u] = m
		}
	}
	return g, rows.Err()
}

// manager 返回用户在项目内的有效上级：项目内上级优先，否则全局直属上级。
func (g *relationGraph) manager(projectID, userID string) string {
	if projectID != "" {
		if m := g.project[projectID][userID]; m != "" {
			return m
		}
	}
	return g.global[userID]
}

// subordinates 返回用户在项目内有效汇报链上的全部下级（仅限项目有效成员）。
func (g *relationGraph) subordinates(projectID, userID string) map[string]bool {
	out := map[string]bool{}
	for member := range g.members[projectID] {
		seen := map[string]bool{member: true}
		for cur := g.manager(projectID, member); cur != ""; cur = g.manager(projectID, cur) {
			if cur == userID {
				out[member] = true
				break
			}
			if seen[cur] {
				break
			}
			seen[cur] = true
		}
	}
	return out
}

// globalSubordinates 返回全局直属关系下的全部下级。
func (g *relationGraph) globalSubordinates(userID string) map[string]bool {
	out := map[string]bool{}
	for member := range g.global {
		seen := map[string]bool{member: true}
		for cur := g.global[member]; cur != ""; cur = g.global[cur] {
			if cur == userID {
				out[member] = true
				break
			}
			if seen[cur] {
				break
			}
			seen[cur] = true
		}
	}
	return out
}

// validate 校验全局关系与每个项目的有效链均无自指和循环。
func (g *relationGraph) validate() error {
	check := func(projectID string, users []string) error {
		for _, start := range users {
			seen := map[string]bool{start: true}
			for cur := g.manager(projectID, start); cur != ""; cur = g.manager(projectID, cur) {
				if seen[cur] {
					if projectID == "" {
						return httpError(400, "汇报关系存在循环，请调整后再保存")
					}
					return httpError(400, "该调整会使项目内上级与全局上级共同形成循环，请先调整项目内关系")
				}
				seen[cur] = true
			}
		}
		return nil
	}
	users := []string{}
	for u := range g.global {
		users = append(users, u)
	}
	if err := check("", users); err != nil {
		return err
	}
	for p, members := range g.members {
		list := []string{}
		for u := range members {
			list = append(list, u)
		}
		if err := check(p, list); err != nil {
			return err
		}
	}
	return nil
}

// ReportingRelation 是一条全局直属关系。
type ReportingRelation struct {
	UserID      string `json:"userId"`      // 下级
	UserName    string `json:"userName"`    // 下级姓名
	ManagerID   string `json:"managerId"`   // 直属上级
	ManagerName string `json:"managerName"` // 上级姓名
}

func (a *App) listReportingRelations(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	if _, ok := a.require(w, r, "system.relations.view"); !ok {
		return
	}
	g, err := loadRelationGraph(r.Context(), a.collab.db)
	if err != nil {
		failErr(w, err)
		return
	}
	out := []ReportingRelation{}
	for u, m := range g.global {
		out = append(out, ReportingRelation{UserID: u, UserName: a.collabDisplayName(r.Context(), u), ManagerID: m, ManagerName: a.collabDisplayName(r.Context(), m)})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UserName < out[j].UserName })
	writeJSON(w, 200, out)
}

// saveReportingRelation 设置或清除用户的全局直属上级；调整只影响新工作项，并提示失去审批资格的候选。
func (a *App) saveReportingRelation(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	actor, ok := a.require(w, r, "system.relations.manage")
	if !ok {
		return
	}
	var in struct {
		UserID    string `json:"userId"`    // 下级
		ManagerID string `json:"managerId"` // 直属上级，空值表示清除
	}
	if !decode(w, r, &in) {
		return
	}
	if in.UserID == "" || in.UserID == in.ManagerID {
		fail(w, 400, "不能把自己设为上级")
		return
	}
	if !a.userActive(r.Context(), in.UserID) || (in.ManagerID != "" && !a.userActive(r.Context(), in.ManagerID)) {
		fail(w, 400, "用户或上级不是有效账号")
		return
	}
	now := a.now()
	warnings := []string{}
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		var before string
		_ = tx.QueryRowContext(r.Context(), `SELECT manager_id FROM reporting_relations WHERE user_id = ?`, in.UserID).Scan(&before)
		if in.ManagerID == "" {
			if _, e := tx.ExecContext(r.Context(), `DELETE FROM reporting_relations WHERE user_id = ?`, in.UserID); e != nil {
				return e
			}
		} else if _, e := tx.ExecContext(r.Context(), `INSERT INTO reporting_relations(user_id, manager_id, changed_by, updated_at) VALUES(?,?,?,?)
			ON CONFLICT(user_id) DO UPDATE SET manager_id = excluded.manager_id, changed_by = excluded.changed_by, updated_at = excluded.updated_at`, in.UserID, in.ManagerID, actor.ID, ms(now)); e != nil {
			return e
		}
		g, e := loadRelationGraph(r.Context(), tx)
		if e != nil {
			return e
		}
		if e = g.validate(); e != nil {
			return e
		}
		// 提示：新上级在下级参与的项目中没有审批资格时，审批会继续向负责人或兜底审批人回退。
		if in.ManagerID != "" {
			rows, e := tx.QueryContext(r.Context(), `SELECT p.id, p.name FROM project_members m JOIN projects p ON p.id = m.project_id WHERE m.user_id = ? AND m.left_at IS NULL AND p.archived_at IS NULL`, in.UserID)
			if e != nil {
				return e
			}
			type pr struct{ id, name string }
			list := []pr{}
			for rows.Next() {
				var x pr
				_ = rows.Scan(&x.id, &x.name)
				list = append(list, x)
			}
			rows.Close()
			for _, x := range list {
				if g.project[x.id][in.UserID] != "" {
					continue
				}
				if !a.approverEligible(r.Context(), tx, x.id, in.ManagerID, in.UserID, "work.deadline.approve") {
					warnings = append(warnings, "新上级在项目「"+x.name+"」中没有审批资格，审批将按规则回退")
				}
			}
		}
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: actor.ID, ActorName: userDisplay(actor), Action: "relation.global", ResourceKind: "user", ResourceID: in.UserID, Before: before, After: in.ManagerID, RequestID: requestID(r)}); e != nil {
			return e
		}
		return bumpAuthzEpoch(r.Context(), tx)
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "warnings": warnings})
}

// userActive 判断账号为有效状态且仍存在于旧用户存储。
func (a *App) userActive(ctx context.Context, userID string) bool {
	if s, ok := ctx.Value(collabAccountSnapshotKey{}).(collabAccountSnapshot); ok {
		_, exists := s.Names[userID]
		return exists && userID != "" && a.accountState(ctx, userID) == "active"
	}
	return userID != "" && a.accountState(ctx, userID) == "active" && a.userExists(userID)
}

// displayName 返回账号当前显示姓名；账号已删除时使用生命周期中的姓名快照。
func (a *App) displayName(userID string) string {
	if userID == "" {
		return ""
	}
	a.store.mu.Lock()
	for _, u := range a.store.state.Users {
		if u.ID == userID {
			a.store.mu.Unlock()
			return userDisplay(u)
		}
	}
	a.store.mu.Unlock()
	var name string
	_ = a.collab.db.QueryRowContext(context.Background(), `SELECT display_name FROM account_lifecycle WHERE user_id = ?`, userID).Scan(&name)
	if name == "" {
		return "已删除账号"
	}
	return name
}
