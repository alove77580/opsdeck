// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"
)

// DeadlineChange 是改期申请或管理员例外改期记录。
type DeadlineChange struct {
	ID                string     `json:"id"`                    // 编号
	WorkID            string     `json:"workId"`                // 工作项
	WorkKey           string     `json:"workKey,omitempty"`     // 工作项编号
	WorkTitle         string     `json:"workTitle,omitempty"`   // 工作项标题
	ProjectID         string     `json:"projectId,omitempty"`   // 项目
	ProjectName       string     `json:"projectName,omitempty"` // 项目名称
	Kind              string     `json:"kind"`                  // request 申请、override 例外改期
	RequesterID       string     `json:"requesterId"`           // 申请人
	RequesterName     string     `json:"requesterName"`         // 申请人姓名
	ApproverID        string     `json:"approverId"`            // 指定审批人
	ApproverName      string     `json:"approverName"`          // 审批人姓名
	OldDeadlineAt     time.Time  `json:"oldDeadlineAt"`         // 原截止时间
	NewDeadlineAt     time.Time  `json:"newDeadlineAt"`         // 目标截止时间
	BaseVersion       int        `json:"baseDeadlineVersion"`   // 申请时截止版本
	Reason            string     `json:"reason"`                // 原因
	Impact            string     `json:"impact"`                // 影响说明
	ExceedsProjectEnd bool       `json:"exceedsProjectEnd"`     // 是否超过项目结束日期
	Status            string     `json:"status"`                // 状态
	DecisionReason    string     `json:"decisionReason"`        // 审批意见
	DecidedBy         string     `json:"decidedBy"`             // 处理人
	DecidedByName     string     `json:"decidedByName"`         // 处理人姓名
	DecidedAt         *time.Time `json:"decidedAt,omitempty"`   // 处理时间
	CreatedAt         time.Time  `json:"createdAt"`             // 提交时间
	Version           int64      `json:"version"`               // 版本
	CanDecide         bool       `json:"canDecide"`             // 当前账号能否审批
}

// Acceptance 是验收记录。
type Acceptance struct {
	ID             string     `json:"id"`                    // 编号
	WorkID         string     `json:"workId"`                // 工作项
	WorkKey        string     `json:"workKey,omitempty"`     // 工作项编号
	WorkTitle      string     `json:"workTitle,omitempty"`   // 工作项标题
	ProjectID      string     `json:"projectId,omitempty"`   // 项目
	ProjectName    string     `json:"projectName,omitempty"` // 项目名称
	Cycle          int        `json:"cycle"`                 // 完成批次
	SubmitterID    string     `json:"submitterId"`           // 提交人
	SubmitterName  string     `json:"submitterName"`         // 提交人姓名
	ApproverID     string     `json:"approverId"`            // 验收人
	ApproverName   string     `json:"approverName"`          // 验收人姓名
	ProposedBp     int        `json:"proposedBp"`            // 拟贡献
	Note           string     `json:"note"`                  // 完成说明
	Status         string     `json:"status"`                // 状态
	DecisionReason string     `json:"decisionReason"`        // 验收意见
	DecidedByName  string     `json:"decidedByName"`         // 处理人姓名
	DecidedAt      *time.Time `json:"decidedAt,omitempty"`   // 处理时间
	CreatedAt      time.Time  `json:"createdAt"`             // 提交时间
	Version        int64      `json:"version"`               // 版本
	CanDecide      bool       `json:"canDecide"`             // 当前账号能否验收
}

const deadlineColumns = `d.id, d.work_id, d.kind, d.requester_id, d.requester_name, COALESCE(d.approver_id,''), d.approver_name, d.old_deadline_at, d.new_deadline_at, d.base_deadline_version, d.reason, d.impact, d.exceeds_project_end, d.status, d.decision_reason, COALESCE(d.decided_by,''), d.decided_by_name, d.decided_at, d.created_at, d.version, w.number, w.title, p.code, p.id, p.name`

func scanDeadline(row interface{ Scan(...any) error }) (DeadlineChange, error) {
	var d DeadlineChange
	var oldAt, newAt, created int64
	var decided sql.NullInt64
	var number int
	var code string
	err := row.Scan(&d.ID, &d.WorkID, &d.Kind, &d.RequesterID, &d.RequesterName, &d.ApproverID, &d.ApproverName, &oldAt, &newAt, &d.BaseVersion, &d.Reason, &d.Impact, &d.ExceedsProjectEnd, &d.Status, &d.DecisionReason, &d.DecidedBy, &d.DecidedByName, &decided, &created, &d.Version, &number, &d.WorkTitle, &code, &d.ProjectID, &d.ProjectName)
	d.OldDeadlineAt, d.NewDeadlineAt, d.CreatedAt, d.DecidedAt = fromMS(oldAt), fromMS(newAt), fromMS(created), timePtr(decided)
	d.WorkKey = workNumber(code, number)
	return d, err
}

const deadlineFrom = ` FROM deadline_requests d JOIN work_items w ON w.id = d.work_id JOIN projects p ON p.id = w.project_id`

func pendingDeadline(ctx context.Context, q queryer, workID string) (DeadlineChange, error) {
	return scanDeadline(q.QueryRowContext(ctx, `SELECT `+deadlineColumns+deadlineFrom+` WHERE d.work_id = ? AND d.status = 'pending'`, workID))
}

const acceptanceColumns = `c.id, c.work_id, c.cycle, c.submitter_id, c.submitter_name, c.approver_id, c.approver_name, c.proposed_bp, c.note, c.status, c.decision_reason, c.decided_by_name, c.decided_at, c.created_at, c.version, w.number, w.title, p.code, p.id, p.name`

func scanAcceptance(row interface{ Scan(...any) error }) (Acceptance, error) {
	var c Acceptance
	var created int64
	var decided sql.NullInt64
	var number int
	var code string
	err := row.Scan(&c.ID, &c.WorkID, &c.Cycle, &c.SubmitterID, &c.SubmitterName, &c.ApproverID, &c.ApproverName, &c.ProposedBp, &c.Note, &c.Status, &c.DecisionReason, &c.DecidedByName, &decided, &created, &c.Version, &number, &c.WorkTitle, &code, &c.ProjectID, &c.ProjectName)
	c.CreatedAt, c.DecidedAt = fromMS(created), timePtr(decided)
	c.WorkKey = workNumber(code, number)
	return c, err
}

const acceptanceFrom = ` FROM work_acceptances c JOIN work_items w ON w.id = c.work_id JOIN projects p ON p.id = w.project_id`

func pendingAcceptance(ctx context.Context, q queryer, workID string) (Acceptance, error) {
	return scanAcceptance(q.QueryRowContext(ctx, `SELECT `+acceptanceColumns+acceptanceFrom+` WHERE c.work_id = ? AND c.status = 'pending'`, workID))
}

// requestDeadlineChange 当前负责人提交改期：新时间与原因必填，审批人由后端按快照确定。
func (a *App) requestDeadlineChange(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.deadline.request")
	if !ok {
		return
	}
	var in struct {
		NewDeadlineAt   string `json:"newDeadlineAt"`   // 目标截止时间 ISO 8601
		NewDeadlineDate string `json:"newDeadlineDate"` // 只给日期时按项目时区 18:00
		Reason          string `json:"reason"`          // 原因，必填
		Impact          string `json:"impact"`          // 影响说明，可选
		ExpectedVersion int64  `json:"expectedVersion"` // 工作项版本
	}
	if !decode(w, r, &in) {
		return
	}
	reason, err := validReason(in.Reason, true)
	if err != nil {
		failErr(w, err)
		return
	}
	impact, err := validReason(in.Impact, false)
	if err != nil {
		failErr(w, err)
		return
	}
	idem, err := requestIdempotency(r, u.ID, "deadline.request", in)
	if err != nil {
		failErr(w, err)
		return
	}
	id := r.PathValue("id")
	a.runIdempotent(w, r, idem, func(tx *sql.Tx, now time.Time) (any, error) {
		x, p, _, _, e := a.workMutation(r, tx, u, id, "work.deadline.request", in.ExpectedVersion, now)
		if e != nil {
			return nil, e
		}
		if x.AssigneeID != u.ID {
			return nil, httpError(403, "只有当前负责人可以申请改期")
		}
		if x.Status == "done" || x.Status == "cancelled" {
			return nil, httpError(409, "已完成或已取消的工作项不能申请改期")
		}
		target, e := deadlineFromInput(p, in.NewDeadlineAt, in.NewDeadlineDate)
		if e != nil {
			return nil, e
		}
		if target.Equal(x.DeadlineAt) {
			return nil, httpError(400, "新截止时间必须与原时间不同")
		}
		if !target.After(now) {
			return nil, httpError(400, "新截止时间必须晚于当前时间")
		}
		if x.ApproverID == "" || x.ApproverID == u.ID || !a.approverEligible(r.Context(), tx, p.ID, x.ApproverID, u.ID, "work.deadline.approve") {
			return nil, httpError(409, "当前没有可用的独立审批人，请联系项目负责人移交审批人后再申请")
		}
		end, _ := projectEndInstant(p)
		exceeds := !end.IsZero() && target.After(end)
		reqID := newID()
		if _, e = tx.ExecContext(r.Context(), `INSERT INTO deadline_requests(id, work_id, kind, requester_id, requester_name, approver_id, approver_name, old_deadline_at, new_deadline_at, base_deadline_version, reason, impact, exceeds_project_end, status, created_at, updated_at)
			VALUES(?,?, 'request', ?,?,?,?,?,?,?,?,?,?, 'pending', ?, ?)`, reqID, x.ID, u.ID, userDisplay(u), x.ApproverID, a.collabDisplayName(r.Context(), x.ApproverID), ms(x.DeadlineAt), ms(target), x.DeadlineVersion, reason, impact, exceeds, ms(now), ms(now)); e != nil {
			if strings.Contains(e.Error(), "UNIQUE") {
				return nil, httpError(409, "该工作项已有待审批的改期申请")
			}
			return nil, e
		}
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "deadline.request", ResourceKind: "deadline_request", ResourceID: reqID, ProjectID: p.ID, Before: x.DeadlineAt, After: target, Reason: reason, RequestID: requestID(r)}); e != nil {
			return nil, e
		}
		loc := projectLocation(p)
		if e = a.emitEvent(r.Context(), tx, now, notifyEvent{Key: "deadline.requested:" + reqID, Kind: "deadline.requested", ProjectID: p.ID, WorkID: x.ID,
			Title: "改期待审批：" + x.Key, Summary: fmt.Sprintf("%s：%s → %s", x.Title, x.DeadlineAt.In(loc).Format("01-02 15:04"), target.In(loc).Format("01-02 15:04")), Recipients: []string{x.ApproverID}}); e != nil {
			return nil, e
		}
		return map[string]any{"id": reqID, "status": "pending", "exceedsProjectEnd": exceeds}, nil
	})
}

// decideDeadline 审批改期：只能由指定审批人处理，重新校验权限、截止版本与目标时间；通过后事务内更新截止时间与提醒计划。
func (a *App) decideDeadline(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.deadline.approve")
	if !ok {
		return
	}
	var in struct {
		Approve         bool   `json:"approve"`         // true 通过，false 驳回
		Reason          string `json:"reason"`          // 意见，驳回必填
		ExpectedVersion int64  `json:"expectedVersion"` // 申请版本
	}
	if !decode(w, r, &in) {
		return
	}
	reason, err := validReason(in.Reason, !in.Approve)
	if err != nil {
		failErr(w, err)
		return
	}
	idem, err := requestIdempotency(r, u.ID, "deadline.decision", in)
	if err != nil {
		failErr(w, err)
		return
	}
	id := r.PathValue("id")
	a.runIdempotent(w, r, idem, func(tx *sql.Tx, now time.Time) (any, error) {
		d, e := scanDeadline(tx.QueryRowContext(r.Context(), `SELECT `+deadlineColumns+deadlineFrom+` WHERE d.id = ?`, id))
		if errors.Is(e, sql.ErrNoRows) {
			return nil, errNotFound
		}
		if e != nil {
			return nil, e
		}
		if d.ApproverID != u.ID {
			return nil, errNotFound
		}
		if d.Status != "pending" {
			return nil, httpError(409, "申请已处理或已失效")
		}
		if d.Version != in.ExpectedVersion {
			return nil, httpError(409, "申请已变化，请刷新后重试")
		}
		if d.RequesterID == u.ID {
			return nil, httpError(403, "审批人不能审批自己的申请")
		}
		x, p, _, _, e := a.workMutation(r, tx, u, d.WorkID, "", 0, now)
		if e != nil {
			return nil, e
		}
		if !a.approverEligible(r.Context(), tx, p.ID, u.ID, d.RequesterID, "work.deadline.approve") {
			return nil, httpError(403, "您已失去该工作项的审批资格，请联系项目负责人移交")
		}
		status := "rejected"
		if in.Approve {
			if x.DeadlineVersion != d.BaseVersion {
				return nil, httpError(409, "工作项截止时间已变化，请申请人撤回后重新提交")
			}
			if !d.NewDeadlineAt.After(now) {
				return nil, httpError(409, "目标时间已过去，不能通过，请申请人撤回后重新提交")
			}
			if d.ExceedsProjectEnd {
				z, _ := a.loadAuthzQT(r.Context(), tx, u.ID)
				pref, _ := a.projectRefFor(r.Context(), tx, p.ID, u.ID)
				if !z.canProject("project.edit", pref) {
					return nil, httpError(403, "目标时间超过项目结束日期，通过需要项目管理权限")
				}
			}
			status = "approved"
			if e = bumpWork(r, tx, x.ID, x.Version, now, `deadline_at = ?, deadline_version = deadline_version + 1`, ms(d.NewDeadlineAt)); e != nil {
				return nil, e
			}
			x.DeadlineAt, x.DeadlineVersion = d.NewDeadlineAt, x.DeadlineVersion+1
			if e = a.scheduleReminders(r.Context(), tx, x, p, now, false); e != nil {
				return nil, e
			}
		}
		res, e := tx.ExecContext(r.Context(), `UPDATE deadline_requests SET status = ?, decision_reason = ?, decided_by = ?, decided_by_name = ?, decided_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ? AND status = 'pending'`,
			status, reason, u.ID, userDisplay(u), ms(now), ms(now), d.ID, d.Version)
		if e != nil {
			return nil, e
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return nil, httpError(409, "申请已被处理")
		}
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "deadline." + status, ResourceKind: "deadline_request", ResourceID: d.ID, ProjectID: p.ID, Before: d.OldDeadlineAt, After: d.NewDeadlineAt, Reason: reason, RequestID: requestID(r)}); e != nil {
			return nil, e
		}
		label := map[string]string{"approved": "已通过", "rejected": "已驳回"}[status]
		if e = a.emitEvent(r.Context(), tx, now, notifyEvent{Key: "deadline.decided:" + d.ID, Kind: "deadline.decided", ProjectID: p.ID, WorkID: x.ID,
			Title: "改期申请" + label + "：" + x.Key, Summary: x.Title + strings.TrimSuffix("，意见："+reason, "，意见："), Recipients: []string{d.RequesterID, x.AssigneeID}}); e != nil {
			return nil, e
		}
		return map[string]any{"id": d.ID, "status": status}, nil
	})
}

// withdrawDeadline 申请人在审批前撤回。
func (a *App) withdrawDeadline(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		ExpectedVersion int64 `json:"expectedVersion"` // 申请版本
	}
	if !decode(w, r, &in) {
		return
	}
	now := a.now()
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		res, e := tx.ExecContext(r.Context(), `UPDATE deadline_requests SET status = 'withdrawn', decided_by = ?, decided_by_name = ?, decided_at = ?, updated_at = ?, version = version + 1
			WHERE id = ? AND requester_id = ? AND status = 'pending' AND version = ?`, u.ID, userDisplay(u), ms(now), ms(now), r.PathValue("id"), u.ID, in.ExpectedVersion)
		if e != nil {
			return e
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return httpError(409, "申请不存在、已处理或已变化")
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "deadline.withdraw", ResourceKind: "deadline_request", ResourceID: r.PathValue("id"), RequestID: requestID(r)})
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// transferApproval 显式移交改期或验收的审批人，记录原人、新人、原因并通知双方及申请人。
func (a *App) transferApproval(w http.ResponseWriter, r *http.Request, kind string) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		ApproverID      string `json:"approverId"`      // 新审批人
		Reason          string `json:"reason"`          // 移交原因
		ExpectedVersion int64  `json:"expectedVersion"` // 申请版本
	}
	if !decode(w, r, &in) {
		return
	}
	reason, err := validReason(in.Reason, true)
	if err != nil {
		failErr(w, err)
		return
	}
	table, perm, applicantCol := "deadline_requests", "work.deadline.approve", "requester_id"
	if kind == "acceptance" {
		table, perm, applicantCol = "work_acceptances", "work.accept", "submitter_id"
	}
	id := r.PathValue("id")
	now := a.now()
	err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		var workID, oldApprover, applicant, status string
		var version int64
		if e := tx.QueryRowContext(r.Context(), `SELECT work_id, COALESCE(approver_id,''), `+applicantCol+`, status, version FROM `+table+` WHERE id = ?`, id).Scan(&workID, &oldApprover, &applicant, &status, &version); e != nil {
			return errNotFound
		}
		x, p, _, _, e := a.workMutation(r, tx, u, workID, "", 0, now)
		if e != nil {
			return e
		}
		if e = a.requireTransferRight(r, tx, u, p); e != nil {
			return e
		}
		if status != "pending" || version != in.ExpectedVersion {
			return httpError(409, "申请已处理或已变化，请刷新后重试")
		}
		if in.ApproverID == oldApprover || !a.approverEligible(r.Context(), tx, p.ID, in.ApproverID, applicant, perm) {
			return httpError(400, "新审批人无效：必须为有效账号、具备审批权限、可访问该工作项且不是申请人")
		}
		if _, e = tx.ExecContext(r.Context(), `UPDATE `+table+` SET approver_id = ?, approver_name = ?, updated_at = ?, version = version + 1 WHERE id = ?`, in.ApproverID, a.collabDisplayName(r.Context(), in.ApproverID), ms(now), id); e != nil {
			return e
		}
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: kind + ".transfer", ResourceKind: table, ResourceID: id, ProjectID: p.ID, Before: oldApprover, After: in.ApproverID, Reason: reason, RequestID: requestID(r)}); e != nil {
			return e
		}
		return a.emitEvent(r.Context(), tx, now, notifyEvent{Key: kind + ".transferred:" + id + ":" + in.ApproverID, Kind: "approval.transferred", ProjectID: p.ID, WorkID: x.ID,
			Title: "审批已移交：" + x.Key, Summary: fmt.Sprintf("%s 的%s审批由 %s 移交给 %s，原因：%s", x.Title, map[string]string{"deadline": "改期", "acceptance": "验收"}[kind], a.collabDisplayName(r.Context(), oldApprover), a.collabDisplayName(r.Context(), in.ApproverID), reason),
			Recipients: []string{oldApprover, in.ApproverID, applicant}})
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (a *App) transferDeadline(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	a.transferApproval(w, r, "deadline")
}
func (a *App) transferAcceptance(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	a.transferApproval(w, r, "acceptance")
}

// requireTransferRight 移交需要项目成员管理权限或系统汇报关系维护（接管）权限。
func (a *App) requireTransferRight(r *http.Request, tx *sql.Tx, u User, p Project) error {
	z, e := a.loadAuthzQT(r.Context(), tx, u.ID)
	if e != nil {
		return e
	}
	pref, _ := a.projectRefFor(r.Context(), tx, p.ID, u.ID)
	if !z.canProject("project.members.manage", pref) && !(z.has("system.relations.manage") && z.canProject("project.view", pref)) {
		return httpError(403, "移交审批需要项目成员管理或接管权限")
	}
	return nil
}

// transferWorkApprover 移交工作项审批人快照，用于审批人失效或汇报关系调整后的历史待办。
func (a *App) transferWorkApprover(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		ApproverID      string `json:"approverId"`      // 新审批人
		Reason          string `json:"reason"`          // 移交原因
		ExpectedVersion int64  `json:"expectedVersion"` // 工作项版本
	}
	if !decode(w, r, &in) {
		return
	}
	reason, err := validReason(in.Reason, true)
	if err != nil {
		failErr(w, err)
		return
	}
	id := r.PathValue("id")
	now := a.now()
	err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		x, p, _, _, e := a.workMutation(r, tx, u, id, "", in.ExpectedVersion, now)
		if e != nil {
			return e
		}
		if e = a.requireTransferRight(r, tx, u, p); e != nil {
			return e
		}
		if in.ApproverID == x.ApproverID || (!a.approverEligible(r.Context(), tx, p.ID, in.ApproverID, x.AssigneeID, "work.deadline.approve") && !a.approverEligible(r.Context(), tx, p.ID, in.ApproverID, x.AssigneeID, "work.accept")) {
			return httpError(400, "新审批人无效：必须为有效账号、具备审批权限、可访问该工作项且不是负责人本人")
		}
		if e = bumpWork(r, tx, x.ID, x.Version, now, `approver_id = ?, approver_name = ?`, in.ApproverID, a.collabDisplayName(r.Context(), in.ApproverID)); e != nil {
			return e
		}
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "work.approver.transfer", ResourceKind: "work", ResourceID: x.ID, ProjectID: p.ID, Before: x.ApproverID, After: in.ApproverID, Reason: reason, RequestID: requestID(r)}); e != nil {
			return e
		}
		return a.emitEvent(r.Context(), tx, now, notifyEvent{Key: fmt.Sprintf("work.approver:%s:%d", x.ID, x.Version), Kind: "approval.transferred", ProjectID: p.ID, WorkID: x.ID,
			Title: "工作项审批人已移交：" + x.Key, Summary: fmt.Sprintf("%s 的审批人由 %s 改为 %s，原因：%s", x.Title, a.collabDisplayName(r.Context(), x.ApproverID), a.collabDisplayName(r.Context(), in.ApproverID), reason),
			Recipients: []string{x.ApproverID, in.ApproverID, x.AssigneeID}})
	})
	if err != nil {
		failErr(w, err)
		return
	}
	a.respondWork(w, r, u, id)
}

// overrideDeadline 管理员例外改期：原因必填并再次确认，使原待审批申请失效、重建提醒计划。
func (a *App) overrideDeadline(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.deadline.override")
	if !ok {
		return
	}
	var in struct {
		NewDeadlineAt   string `json:"newDeadlineAt"`   // 目标截止时间
		NewDeadlineDate string `json:"newDeadlineDate"` // 目标截止日期
		Reason          string `json:"reason"`          // 原因，必填
		Confirmed       bool   `json:"confirmed"`       // 二次确认
		ExpectedVersion int64  `json:"expectedVersion"` // 工作项版本
	}
	if !decode(w, r, &in) {
		return
	}
	reason, err := validReason(in.Reason, true)
	if err != nil || !in.Confirmed {
		fail(w, 400, "例外改期必须填写原因并确认")
		return
	}
	idem, err := requestIdempotency(r, u.ID, "deadline.override", in)
	if err != nil {
		failErr(w, err)
		return
	}
	id := r.PathValue("id")
	a.runIdempotent(w, r, idem, func(tx *sql.Tx, now time.Time) (any, error) {
		x, p, _, _, e := a.workMutation(r, tx, u, id, "work.deadline.override", in.ExpectedVersion, now)
		if e != nil {
			return nil, e
		}
		if x.Status == "done" || x.Status == "cancelled" {
			return nil, httpError(409, "已完成或已取消的工作项不能改期")
		}
		target, e := deadlineFromInput(p, in.NewDeadlineAt, in.NewDeadlineDate)
		if e != nil {
			return nil, e
		}
		if target.Equal(x.DeadlineAt) || !target.After(now) {
			return nil, httpError(400, "新截止时间必须不同于原时间且晚于当前时间")
		}
		if _, e = tx.ExecContext(r.Context(), `UPDATE deadline_requests SET status = 'expired', decision_reason = '管理员例外改期，申请失效', decided_by = ?, decided_by_name = ?, decided_at = ?, updated_at = ?, version = version + 1 WHERE work_id = ? AND status = 'pending'`,
			u.ID, userDisplay(u), ms(now), ms(now), x.ID); e != nil {
			return nil, e
		}
		end, _ := projectEndInstant(p)
		rid := newID()
		if _, e = tx.ExecContext(r.Context(), `INSERT INTO deadline_requests(id, work_id, kind, requester_id, requester_name, old_deadline_at, new_deadline_at, base_deadline_version, reason, exceeds_project_end, status, decided_by, decided_by_name, decided_at, created_at, updated_at)
			VALUES(?,?, 'override', ?,?,?,?,?,?,?, 'approved', ?,?,?,?,?)`, rid, x.ID, u.ID, userDisplay(u), ms(x.DeadlineAt), ms(target), x.DeadlineVersion, reason, !end.IsZero() && target.After(end), u.ID, userDisplay(u), ms(now), ms(now), ms(now)); e != nil {
			return nil, e
		}
		if e = bumpWork(r, tx, x.ID, x.Version, now, `deadline_at = ?, deadline_version = deadline_version + 1`, ms(target)); e != nil {
			return nil, e
		}
		// 审计需记录改期前的截止时间，必须在更新内存副本前保存。
		previous := x.DeadlineAt
		x.DeadlineAt, x.DeadlineVersion = target, x.DeadlineVersion+1
		if e = a.scheduleReminders(r.Context(), tx, x, p, now, false); e != nil {
			return nil, e
		}
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "deadline.override", ResourceKind: "work", ResourceID: x.ID, ProjectID: p.ID, Before: previous, After: target, Reason: reason, RequestID: requestID(r)}); e != nil {
			return nil, e
		}
		loc := projectLocation(p)
		if e = a.emitEvent(r.Context(), tx, now, notifyEvent{Key: "deadline.override:" + rid, Kind: "deadline.override", ProjectID: p.ID, WorkID: x.ID,
			Title: "管理员例外改期：" + x.Key, Summary: fmt.Sprintf("%s 截止时间改为 %s，原因：%s", x.Title, target.In(loc).Format("2006-01-02 15:04"), reason), Recipients: []string{x.AssigneeID, x.ApproverID, p.OwnerID}, Exclude: u.ID}); e != nil {
			return nil, e
		}
		return map[string]any{"id": rid, "deadlineAt": target}, nil
	})
}

// decideAcceptance 验收通过或退回：通过时重新检查权限、版本与进度额度才写正式贡献；额度不足保持待验收。
func (a *App) decideAcceptance(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.accept")
	if !ok {
		return
	}
	var in struct {
		Approve         bool   `json:"approve"`         // true 通过，false 退回
		Reason          string `json:"reason"`          // 意见，退回必填
		ExpectedVersion int64  `json:"expectedVersion"` // 验收记录版本
	}
	if !decode(w, r, &in) {
		return
	}
	reason, err := validReason(in.Reason, !in.Approve)
	if err != nil {
		failErr(w, err)
		return
	}
	idem, err := requestIdempotency(r, u.ID, "acceptance.decision", in)
	if err != nil {
		failErr(w, err)
		return
	}
	id := r.PathValue("id")
	a.runIdempotent(w, r, idem, func(tx *sql.Tx, now time.Time) (any, error) {
		c, e := scanAcceptance(tx.QueryRowContext(r.Context(), `SELECT `+acceptanceColumns+acceptanceFrom+` WHERE c.id = ?`, id))
		if errors.Is(e, sql.ErrNoRows) || (e == nil && c.ApproverID != u.ID) {
			return nil, errNotFound
		}
		if e != nil {
			return nil, e
		}
		if c.Status != "pending" {
			return nil, httpError(409, "验收已处理或已失效")
		}
		if c.Version != in.ExpectedVersion {
			return nil, httpError(409, "验收记录已变化，请刷新后重试")
		}
		if c.SubmitterID == u.ID {
			return nil, httpError(403, "不能验收自己的提交")
		}
		x, p, _, _, e := a.workMutation(r, tx, u, c.WorkID, "", 0, now)
		if e != nil {
			return nil, e
		}
		if !a.approverEligible(r.Context(), tx, p.ID, u.ID, c.SubmitterID, "work.accept") {
			return nil, httpError(403, "您已失去该工作项的验收资格，请联系项目负责人移交")
		}
		if x.Status != "pending_acceptance" || x.CompletionCycle != c.Cycle {
			return nil, httpError(409, "工作项状态已变化")
		}
		status := "returned"
		result := map[string]any{"id": c.ID}
		if in.Approve {
			// 验收人不得修改提交值；额度不足时返回冲突并保持待验收，由研发撤回重填。
			before, after, pstatus, e := a.finishCompletionTx(r, tx, now, x, p, u, c.ProposedBp, c.Cycle, c.Note)
			if e != nil {
				return nil, e
			}
			status = "approved"
			result["beforeBp"], result["afterBp"], result["projectStatus"] = before, after, pstatus
		} else {
			if e = bumpWork(r, tx, x.ID, x.Version, now, `status = 'in_progress', proposed_bp = NULL`); e != nil {
				return nil, e
			}
		}
		res, e := tx.ExecContext(r.Context(), `UPDATE work_acceptances SET status = ?, decision_reason = ?, decided_by = ?, decided_by_name = ?, decided_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ? AND status = 'pending'`,
			status, reason, u.ID, userDisplay(u), ms(now), ms(now), c.ID, c.Version)
		if e != nil {
			return nil, e
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return nil, httpError(409, "验收已被处理")
		}
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "acceptance." + status, ResourceKind: "work_acceptance", ResourceID: c.ID, ProjectID: p.ID, After: map[string]any{"proposedBp": c.ProposedBp}, Reason: reason, RequestID: requestID(r)}); e != nil {
			return nil, e
		}
		if !in.Approve {
			if e = a.emitEvent(r.Context(), tx, now, notifyEvent{Key: "acceptance.returned:" + c.ID, Kind: "work.acceptance.returned", ProjectID: p.ID, WorkID: x.ID, Title: "验收退回：" + x.Key, Summary: x.Title + "，意见：" + reason, Recipients: []string{c.SubmitterID}}); e != nil {
				return nil, e
			}
		} else if e = a.emitEvent(r.Context(), tx, now, notifyEvent{Key: "acceptance.approved:" + c.ID, Kind: "work.acceptance.approved", ProjectID: p.ID, WorkID: x.ID, Title: "验收通过：" + x.Key, Summary: fmt.Sprintf("%s，计入 %s", x.Title, formatBp(c.ProposedBp)), Recipients: []string{c.SubmitterID}}); e != nil {
			return nil, e
		}
		result["status"] = status
		return result, nil
	})
}

// withdrawAcceptance 提交人撤回验收，工作项回到进行中。
func (a *App) withdrawAcceptance(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.complete")
	if !ok {
		return
	}
	var in struct {
		ExpectedVersion int64 `json:"expectedVersion"` // 验收记录版本
	}
	if !decode(w, r, &in) {
		return
	}
	now := a.now()
	var workID string
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		var submitter, status string
		var version int64
		if e := tx.QueryRowContext(r.Context(), `SELECT work_id, submitter_id, status, version FROM work_acceptances WHERE id = ?`, r.PathValue("id")).Scan(&workID, &submitter, &status, &version); e != nil || submitter != u.ID {
			return errNotFound
		}
		if status != "pending" || version != in.ExpectedVersion {
			return httpError(409, "验收已处理或已变化")
		}
		x, p, _, _, e := a.workMutation(r, tx, u, workID, "", 0, now)
		if e != nil {
			return e
		}
		if _, e = tx.ExecContext(r.Context(), `UPDATE work_acceptances SET status = 'withdrawn', decided_by = ?, decided_by_name = ?, decided_at = ?, updated_at = ?, version = version + 1 WHERE id = ?`, u.ID, userDisplay(u), ms(now), ms(now), r.PathValue("id")); e != nil {
			return e
		}
		if e = bumpWork(r, tx, x.ID, x.Version, now, `status = 'in_progress', proposed_bp = NULL`); e != nil {
			return e
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "acceptance.withdraw", ResourceKind: "work_acceptance", ResourceID: r.PathValue("id"), ProjectID: p.ID, RequestID: requestID(r)})
	})
	if err != nil {
		failErr(w, err)
		return
	}
	a.respondWork(w, r, u, workID)
}

// listApprovals 审批中心：待我审批、我发起的、我已处理，按类型分类。
func (a *App) listApprovals(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.view")
	if !ok {
		return
	}
	box := r.URL.Query().Get("box")
	kind := r.URL.Query().Get("type")
	var dcond, ccond string
	switch box {
	case "", "todo":
		box, dcond, ccond = "todo", "d.approver_id = ? AND d.status = 'pending'", "c.approver_id = ? AND c.status = 'pending'"
	case "mine":
		dcond, ccond = "d.requester_id = ? AND d.kind = 'request'", "c.submitter_id = ?"
	case "done":
		dcond, ccond = "d.decided_by = ? AND d.status IN ('approved','rejected') AND d.kind = 'request'", "c.decided_by = ? AND c.status IN ('approved','returned')"
	default:
		fail(w, 400, "分类无效")
		return
	}
	deadlines, acceptances := []DeadlineChange{}, []Acceptance{}
	if kind == "" || kind == "deadline" {
		rows, err := a.collab.db.QueryContext(r.Context(), `SELECT `+deadlineColumns+deadlineFrom+` WHERE `+dcond+` ORDER BY d.created_at DESC LIMIT 500`, u.ID)
		if err != nil {
			failErr(w, err)
			return
		}
		for rows.Next() {
			d, err := scanDeadline(rows)
			if err != nil {
				rows.Close()
				failErr(w, err)
				return
			}
			deadlines = append(deadlines, d)
		}
		rows.Close()
	}
	if kind == "" || kind == "acceptance" {
		rows, err := a.collab.db.QueryContext(r.Context(), `SELECT `+acceptanceColumns+acceptanceFrom+` WHERE `+ccond+` ORDER BY c.created_at DESC LIMIT 500`, u.ID)
		if err != nil {
			failErr(w, err)
			return
		}
		for rows.Next() {
			c, err := scanAcceptance(rows)
			if err != nil {
				rows.Close()
				failErr(w, err)
				return
			}
			acceptances = append(acceptances, c)
		}
		rows.Close()
	}
	// 待我审批：逐条复核当前资格，撤权后仍列出但不可操作。
	if box == "todo" {
		for i := range deadlines {
			deadlines[i].CanDecide = a.approverEligible(r.Context(), a.collab.db, deadlines[i].ProjectID, u.ID, deadlines[i].RequesterID, "work.deadline.approve")
		}
		for i := range acceptances {
			acceptances[i].CanDecide = a.approverEligible(r.Context(), a.collab.db, acceptances[i].ProjectID, u.ID, acceptances[i].SubmitterID, "work.accept")
		}
	}
	writeJSON(w, 200, map[string]any{"deadlines": deadlines, "acceptances": acceptances})
}

// TimelineEntry 是工作项时间线条目。
type TimelineEntry struct {
	At        time.Time `json:"at"`        // 时间
	Kind      string    `json:"kind"`      // audit、comment、deadline、acceptance、progress
	ActorName string    `json:"actorName"` // 操作人
	Action    string    `json:"action"`    // 动作
	Text      string    `json:"text"`      // 说明或原因
	Before    string    `json:"before"`    // 变更前快照（审计为 JSON，改期为原截止时间）
	After     string    `json:"after"`     // 变更后快照（审计为 JSON，改期为目标截止时间）
	ID        string    `json:"id"`        // 来源编号
}

// workTimeline 聚合授权范围内的操作、评论、审批与进度历史。
func (a *App) workTimeline(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.view")
	if !ok {
		return
	}
	x, _, _, err := a.workFor(r, u, r.PathValue("id"), "")
	if err != nil {
		failErr(w, err)
		return
	}
	out := []TimelineEntry{}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT id, occurred_at, actor_name, action, reason, before, after FROM audit_events WHERE resource_kind = 'work' AND resource_id = ?`, x.ID)
	if err == nil {
		for rows.Next() {
			var e TimelineEntry
			var at int64
			_ = rows.Scan(&e.ID, &at, &e.ActorName, &e.Action, &e.Text, &e.Before, &e.After)
			// 例外改期在改期记录中已有完整条目，时间线不再重复展示审计副本。
			if e.Action == "deadline.override" {
				continue
			}
			e.At, e.Kind = fromMS(at), "audit"
			out = append(out, e)
		}
		rows.Close()
	}
	rows, err = a.collab.db.QueryContext(r.Context(), `SELECT id, created_at, author_name, body, hidden_at IS NOT NULL FROM work_comments WHERE work_id = ?`, x.ID)
	if err == nil {
		for rows.Next() {
			var e TimelineEntry
			var at int64
			var hidden bool
			_ = rows.Scan(&e.ID, &at, &e.ActorName, &e.Text, &hidden)
			if hidden {
				e.Text = "（评论已被隐藏）"
			}
			e.At, e.Kind, e.Action = fromMS(at), "comment", "comment"
			out = append(out, e)
		}
		rows.Close()
	}
	rows, err = a.collab.db.QueryContext(r.Context(), `SELECT `+deadlineColumns+deadlineFrom+` WHERE d.work_id = ?`, x.ID)
	if err == nil {
		for rows.Next() {
			d, e := scanDeadline(rows)
			if e != nil {
				continue
			}
			// 截止时间以 RFC3339 返回，由前端按本地时区格式化。
			out = append(out, TimelineEntry{ID: d.ID, At: d.CreatedAt, Kind: "deadline", ActorName: d.RequesterName, Action: "deadline." + d.Kind + "." + d.Status, Text: d.Reason,
				Before: d.OldDeadlineAt.Format(time.RFC3339), After: d.NewDeadlineAt.Format(time.RFC3339)})
		}
		rows.Close()
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].At.After(out[j].At) })
	writeJSON(w, 200, out)
}

// deadlineHistory 返回截止时间变更历史（申请、例外改期及结果）。
func (a *App) deadlineHistory(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.view")
	if !ok {
		return
	}
	x, _, _, err := a.workFor(r, u, r.PathValue("id"), "")
	if err != nil {
		failErr(w, err)
		return
	}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT `+deadlineColumns+deadlineFrom+` WHERE d.work_id = ? ORDER BY d.created_at DESC`, x.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	defer rows.Close()
	out := []DeadlineChange{}
	for rows.Next() {
		d, err := scanDeadline(rows)
		if err != nil {
			failErr(w, err)
			return
		}
		out = append(out, d)
	}
	acc := []Acceptance{}
	rows2, err := a.collab.db.QueryContext(r.Context(), `SELECT `+acceptanceColumns+acceptanceFrom+` WHERE c.work_id = ? ORDER BY c.created_at DESC`, x.ID)
	if err == nil {
		for rows2.Next() {
			if c, e := scanAcceptance(rows2); e == nil {
				acc = append(acc, c)
			}
		}
		rows2.Close()
	}
	writeJSON(w, 200, map[string]any{"deadlines": out, "acceptances": acc})
}
