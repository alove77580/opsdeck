// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"net/http"
	"sort"
	"time"
)

// TeamMemberStat 是团队视图中一名下级在一个项目内的工作量。
type TeamMemberStat struct {
	UserID      string `json:"userId"`      // 下级
	Name        string `json:"name"`        // 姓名
	ProjectID   string `json:"projectId"`   // 项目
	ProjectName string `json:"projectName"` // 项目名称
	Open        int    `json:"open"`        // 未完成
	Overdue     int    `json:"overdue"`     // 逾期
	Blocked     int    `json:"blocked"`     // 阻塞
	Pending     int    `json:"pending"`     // 待验收
}

// workDashboard 本人或团队授权范围内的汇总；团队范围为汇报下级与项目授权的交集，不跨项目扩大可见范围。
func (a *App) workDashboard(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "work.view")
	if !ok {
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	scope := r.URL.Query().Get("scope")
	filterProject := r.URL.Query().Get("projectId")
	now := a.now()
	g, err := loadRelationGraph(r.Context(), a.collab.db)
	if err != nil {
		failErr(w, err)
		return
	}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT `+projectColumns+` FROM projects WHERE archived_at IS NULL ORDER BY code`)
	if err != nil {
		failErr(w, err)
		return
	}
	projects := []Project{}
	for rows.Next() {
		if p, e := scanProject(rows); e == nil {
			projects = append(projects, p)
		}
	}
	rows.Close()
	buckets := map[string][]WorkItem{"today": {}, "soon": {}, "overdue": {}, "inProgress": {}, "pendingAcceptance": {}}
	team := map[string]*TeamMemberStat{}
	globalSubs := g.globalSubordinates(u.ID)
	for _, p := range projects {
		if filterProject != "" && p.ID != filterProject {
			continue
		}
		pref := projectRef{ID: p.ID, OwnerID: p.OwnerID, Member: g.members[p.ID][u.ID]}
		if !z.canProject("work.view", pref) {
			continue
		}
		loc := projectLocation(p)
		subs := g.subordinates(p.ID, u.ID)
		itemRows, err := a.collab.db.QueryContext(r.Context(), `SELECT `+workColumns+workFrom+` WHERE w.project_id = ? AND w.status NOT IN ('done','cancelled')`, p.ID)
		if err != nil {
			failErr(w, err)
			return
		}
		items := []WorkItem{}
		for itemRows.Next() {
			if x, e := scanWork(itemRows, now); e == nil {
				items = append(items, x)
			}
		}
		itemRows.Close()
		for _, x := range items {
			collabs, _ := workCollaborators(r.Context(), a.collab.db, x.ID)
			ref := workRef{Project: pref, AssigneeID: x.AssigneeID, Subordinate: subs[x.AssigneeID]}
			mine := x.AssigneeID == u.ID
			for _, c := range collabs {
				if c == u.ID {
					ref.Collaborator, mine = true, true
				}
			}
			if !z.canWork("work.view", ref) {
				continue
			}
			x.AssigneeName = a.displayName(x.AssigneeID)
			if scope == "team" {
				// 团队：项目内有效链下级或全局下级，且当前账号对该工作项有查看权限。
				if x.AssigneeID == u.ID || !(subs[x.AssigneeID] || (globalSubs[x.AssigneeID] && g.members[p.ID][x.AssigneeID])) {
					continue
				}
				key := x.AssigneeID + "|" + p.ID
				s := team[key]
				if s == nil {
					s = &TeamMemberStat{UserID: x.AssigneeID, Name: x.AssigneeName, ProjectID: p.ID, ProjectName: p.Name}
					team[key] = s
				}
				s.Open++
				if x.Overdue {
					s.Overdue++
				}
				if x.Status == "blocked" {
					s.Blocked++
				}
				if x.Status == "pending_acceptance" {
					s.Pending++
				}
				continue
			}
			if !mine {
				continue
			}
			localNow := now.In(loc)
			dl := x.DeadlineAt.In(loc)
			switch {
			case x.Overdue:
				buckets["overdue"] = append(buckets["overdue"], x)
			case dl.Year() == localNow.Year() && dl.YearDay() == localNow.YearDay():
				buckets["today"] = append(buckets["today"], x)
			case x.DeadlineAt.Sub(now) <= 72*time.Hour:
				buckets["soon"] = append(buckets["soon"], x)
			}
			if x.Status == "in_progress" || x.Status == "blocked" {
				buckets["inProgress"] = append(buckets["inProgress"], x)
			}
			if x.Status == "pending_acceptance" {
				buckets["pendingAcceptance"] = append(buckets["pendingAcceptance"], x)
			}
		}
	}
	if scope == "team" {
		out := []TeamMemberStat{}
		for _, s := range team {
			out = append(out, *s)
		}
		sort.Slice(out, func(i, j int) bool {
			if out[i].Overdue != out[j].Overdue {
				return out[i].Overdue > out[j].Overdue
			}
			return out[i].Name+out[i].ProjectName < out[j].Name+out[j].ProjectName
		})
		writeJSON(w, 200, map[string]any{"members": out, "scopeNote": "当前可见范围：汇报下级与项目授权的交集"})
		return
	}
	for k := range buckets {
		sortWorkByDeadline(buckets[k])
	}
	var approvals int
	_ = a.collab.db.QueryRowContext(r.Context(), `SELECT (SELECT COUNT(*) FROM deadline_requests WHERE approver_id = ? AND status = 'pending') + (SELECT COUNT(*) FROM work_acceptances WHERE approver_id = ? AND status = 'pending')`, u.ID, u.ID).Scan(&approvals)
	writeJSON(w, 200, map[string]any{"buckets": buckets, "approvalsPending": approvals})
}
