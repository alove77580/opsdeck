// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

// WorkItem 是工作项接口结构，与发布执行 Task 完全独立。
type WorkItem struct {
	ID                  string          `json:"id"`                            // 全局 ID
	ProjectID           string          `json:"projectId"`                     // 所属项目
	ProjectCode         string          `json:"projectCode"`                   // 项目编码
	ProjectName         string          `json:"projectName"`                   // 项目名称
	WorkProjectName     string          `json:"workProjectName"`               // 工作项手填项目名称，独立于所属项目
	Number              int             `json:"number"`                        // 项目内序号
	Key                 string          `json:"key"`                           // 显示编号，如 ETL-0012
	Title               string          `json:"title"`                         // 标题
	Description         string          `json:"description"`                   // 描述（纯文本）
	TypeID              string          `json:"typeId"`                        // 类型
	TypeName            string          `json:"typeName"`                      // 类型名称
	Priority            string          `json:"priority"`                      // 优先级
	AssigneeID          string          `json:"assigneeId"`                    // 主要负责人
	AssigneeName        string          `json:"assigneeName"`                  // 负责人姓名
	Collaborators       []UserOption    `json:"collaborators"`                 // 协作人
	ApproverID          string          `json:"approverId"`                    // 审批人快照，空值表示待配置
	ApproverName        string          `json:"approverName"`                  // 审批人姓名
	DeadlineAt          time.Time       `json:"deadlineAt"`                    // 截止时间
	DeadlineVersion     int             `json:"deadlineVersion"`               // 截止版本
	Status              string          `json:"status"`                        // 状态
	Overdue             bool            `json:"overdue"`                       // 是否逾期（独立计算）
	AcceptanceEnabled   bool            `json:"acceptanceEnabled"`             // 验收模式快照
	ProposedBp          *int            `json:"proposedBp,omitempty"`          // 待验收拟贡献
	CompletionCycle     int             `json:"completionCycle"`               // 当前完成批次
	CompletionNote      string          `json:"completionNote"`                // 完成说明
	ContributionBp      *int            `json:"contributionBp,omitempty"`      // 当前有效贡献
	CompletedAt         *time.Time      `json:"completedAt,omitempty"`         // 实际完成时间
	CompletedDeadlineAt *time.Time      `json:"completedDeadlineAt,omitempty"` // 完成时有效截止时间
	BlockedReason       string          `json:"blockedReason"`                 // 阻塞原因
	StatusReason        string          `json:"statusReason"`                  // 最近取消、恢复、重开原因
	CreatedAt           time.Time       `json:"createdAt"`                     // 创建时间
	UpdatedAt           time.Time       `json:"updatedAt"`                     // 修改时间
	CreatedBy           string          `json:"createdBy"`                     // 创建人
	CreatedByName       string          `json:"createdByName"`                 // 创建人姓名
	Version             int64           `json:"version"`                       // 乐观锁版本
	PendingDeadline     *DeadlineChange `json:"pendingDeadline,omitempty"`     // 待处理改期申请
	PendingAcceptance   *Acceptance     `json:"pendingAcceptance,omitempty"`   // 待验收记录
	Capabilities        map[string]bool `json:"capabilities,omitempty"`        // 当前账号对该工作项的能力
}

const workColumns = `w.id, w.project_id, p.code, p.name, w.number, w.title, w.description, w.type_id, t.name, w.priority, w.assignee_id, w.assignee_name, COALESCE(w.approver_id,''), w.approver_name,
	w.deadline_at, w.deadline_version, w.status, w.acceptance_enabled, w.proposed_bp, w.completion_cycle, w.completion_note, w.completed_at, w.completed_deadline_at, w.blocked_reason, w.status_reason,
	w.created_at, w.updated_at, w.created_by, w.created_by_name, w.version, w.work_project_name`

const workFrom = ` FROM work_items w JOIN projects p ON p.id = w.project_id JOIN work_types t ON t.id = w.type_id`

func workNumber(code string, n int) string { return fmt.Sprintf("%s-%04d", code, n) }

func scanWork(row interface{ Scan(...any) error }, now time.Time) (WorkItem, error) {
	var x WorkItem
	var deadline, created, updated int64
	var proposed, completed, completedDeadline sql.NullInt64
	err := row.Scan(&x.ID, &x.ProjectID, &x.ProjectCode, &x.ProjectName, &x.Number, &x.Title, &x.Description, &x.TypeID, &x.TypeName, &x.Priority, &x.AssigneeID, &x.AssigneeName, &x.ApproverID, &x.ApproverName,
		&deadline, &x.DeadlineVersion, &x.Status, &x.AcceptanceEnabled, &proposed, &x.CompletionCycle, &x.CompletionNote, &completed, &completedDeadline, &x.BlockedReason, &x.StatusReason,
		&created, &updated, &x.CreatedBy, &x.CreatedByName, &x.Version, &x.WorkProjectName)
	if err != nil {
		return x, err
	}
	x.Key = workNumber(x.ProjectCode, x.Number)
	x.DeadlineAt, x.CreatedAt, x.UpdatedAt = fromMS(deadline), fromMS(created), fromMS(updated)
	if proposed.Valid {
		v := int(proposed.Int64)
		x.ProposedBp = &v
	}
	x.CompletedAt, x.CompletedDeadlineAt = timePtr(completed), timePtr(completedDeadline)
	x.Overdue = x.Status != "done" && x.Status != "cancelled" && now.After(x.DeadlineAt)
	x.Collaborators = []UserOption{}
	return x, nil
}

func loadWork(ctx context.Context, q queryer, id string, now time.Time) (WorkItem, error) {
	x, err := scanWork(q.QueryRowContext(ctx, `SELECT `+workColumns+workFrom+` WHERE w.id = ?`, id), now)
	if errors.Is(err, sql.ErrNoRows) {
		return x, errNotFound
	}
	return x, err
}

func workCollaborators(ctx context.Context, q queryer, workID string) ([]string, error) {
	rows, err := q.QueryContext(ctx, `SELECT user_id FROM work_collaborators WHERE work_id = ? ORDER BY added_at`, workID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var id string
		_ = rows.Scan(&id)
		out = append(out, id)
	}
	return out, rows.Err()
}

// workRefFor 读取判断工作项授权的事实：项目归属、负责人、协作人与汇报链下级。
func (a *App) workRefFor(ctx context.Context, q queryer, x WorkItem, userID string) (workRef, error) {
	pref, err := a.projectRefFor(ctx, q, x.ProjectID, userID)
	if err != nil {
		return workRef{}, err
	}
	collabs, err := workCollaborators(ctx, q, x.ID)
	if err != nil {
		return workRef{}, err
	}
	ref := workRef{Project: pref, AssigneeID: x.AssigneeID}
	for _, c := range collabs {
		if c == userID {
			ref.Collaborator = true
		}
	}
	if x.AssigneeID != userID {
		g, err := loadRelationGraph(ctx, q)
		if err != nil {
			return ref, err
		}
		ref.Subordinate = g.subordinates(x.ProjectID, userID)[x.AssigneeID]
	}
	return ref, nil
}

// workFor 读取工作项并校验能力；无查看权限统一返回不存在。
func (a *App) workFor(r *http.Request, u User, id, perm string) (WorkItem, workRef, *authz, error) {
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		return WorkItem{}, workRef{}, nil, err
	}
	x, err := loadWork(r.Context(), a.collab.db, id, a.now())
	if err != nil {
		return x, workRef{}, z, err
	}
	ref, err := a.workRefFor(r.Context(), a.collab.db, x, u.ID)
	if err != nil {
		return x, ref, z, err
	}
	if !z.canWork("work.view", ref) {
		return x, ref, z, errNotFound
	}
	if perm != "" && !z.canWork(perm, ref) {
		return x, ref, z, httpError(403, "当前账号没有此操作权限")
	}
	return x, ref, z, nil
}

// enrichWork 补充协作人、当前贡献、待办申请与能力。
func (a *App) enrichWork(ctx context.Context, q queryer, x *WorkItem, z *authz, ref workRef) {
	collabs, _ := workCollaborators(ctx, q, x.ID)
	for _, c := range collabs {
		x.Collaborators = append(x.Collaborators, UserOption{ID: c, Name: a.collabDisplayName(ctx, c)})
	}
	x.AssigneeName = a.collabDisplayName(ctx, x.AssigneeID)
	if x.ApproverID != "" {
		x.ApproverName = a.collabDisplayName(ctx, x.ApproverID)
	}
	if x.Status == "done" {
		var bp int
		if q.QueryRowContext(ctx, `SELECT delta_bp FROM progress_entries WHERE work_id = ? AND cycle = ? AND kind = 'completion'`, x.ID, x.CompletionCycle).Scan(&bp) == nil {
			x.ContributionBp = &bp
		}
	}
	if d, err := pendingDeadline(ctx, q, x.ID); err == nil {
		x.PendingDeadline = &d
	}
	if acc, err := pendingAcceptance(ctx, q, x.ID); err == nil {
		x.PendingAcceptance = &acc
	}
	if z != nil {
		caps := map[string]bool{}
		for _, perm := range []string{"work.edit", "work.assign", "work.transition", "work.complete", "work.reopen", "work.cancel", "work.deadline.request", "work.deadline.override", "work.comment", "work.attachment"} {
			caps[perm] = z.canWork(perm, ref)
		}
		caps["work.deadline.request"] = caps["work.deadline.request"] && x.AssigneeID == z.UserID
		caps["work.complete"] = caps["work.complete"] && (x.AssigneeID == z.UserID || z.canWork("work.complete", workRef{Project: ref.Project, AssigneeID: "\x00other"}))
		caps["project.members.manage"] = z.canProject("project.members.manage", ref.Project)
		x.Capabilities = caps
	}
}

// deadlineFromInput 解析截止时间：完整时间按 ISO 8601；只给日期时转换为项目时区当天 18:00。
func deadlineFromInput(p Project, at, date string) (time.Time, error) {
	if at != "" {
		t, err := time.Parse(time.RFC3339, at)
		if err != nil {
			return t, httpError(400, "截止时间需为带时区的 ISO 8601 格式")
		}
		return t.UTC().Truncate(time.Minute), nil
	}
	if date == "" {
		return time.Time{}, httpError(400, "截止时间必填")
	}
	loc, err := time.LoadLocation(p.Timezone)
	if err != nil {
		return time.Time{}, httpError(400, "项目时区无效")
	}
	d, err := time.ParseInLocation("2006-01-02", date, loc)
	if err != nil {
		return time.Time{}, httpError(400, "截止日期格式应为 YYYY-MM-DD")
	}
	return d.Add(18 * time.Hour).UTC(), nil
}

var workPriorities = map[string]bool{"urgent": true, "high": true, "normal": true, "low": true}

func validReason(s string, required bool) (string, error) {
	s = strings.TrimSpace(s)
	if required && s == "" {
		return s, httpError(400, "请填写原因")
	}
	if utf8.RuneCountInString(s) > 2000 {
		return s, httpError(400, "原因或说明最多 2000 字")
	}
	return s, nil
}

// listWorkItems 分页查询项目工作项，按当前账号可见范围过滤后再计数。
func (a *App) listWorkItems(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.view")
	if !ok {
		return
	}
	p, pref, z, err := a.projectFor(r, u, r.PathValue("id"), "")
	if err != nil {
		failErr(w, err)
		return
	}
	q := r.URL.Query()
	where := []string{"w.project_id = ?"}
	args := []any{p.ID}
	if v := q.Get("status"); v != "" {
		where = append(where, "w.status = ?")
		args = append(args, v)
	}
	if v := q.Get("typeId"); v != "" {
		where = append(where, "w.type_id = ?")
		args = append(args, v)
	}
	if v := q.Get("assigneeId"); v != "" {
		where = append(where, "w.assignee_id = ?")
		args = append(args, v)
	}
	if v := q.Get("priority"); v != "" {
		where = append(where, "w.priority = ?")
		args = append(args, v)
	}
	if v := q.Get("deadlineBefore"); v != "" {
		if t, e := time.Parse(time.RFC3339, v); e == nil {
			where = append(where, "w.deadline_at <= ?")
			args = append(args, ms(t))
		}
	}
	now := a.now()
	if q.Get("overdue") == "true" {
		where = append(where, "w.status NOT IN ('done','cancelled') AND w.deadline_at < ?")
		args = append(args, ms(now))
	}
	if v := strings.TrimSpace(q.Get("q")); v != "" {
		where = append(where, "(w.title LIKE ? OR w.work_project_name LIKE ? OR (? || '-' || substr('0000' || w.number, -4)) LIKE ?)")
		args = append(args, "%"+v+"%", "%"+v+"%", p.Code, "%"+strings.ToUpper(v)+"%")
	}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT `+workColumns+workFrom+` WHERE `+strings.Join(where, " AND ")+` ORDER BY w.number DESC`, args...)
	if err != nil {
		failErr(w, err)
		return
	}
	items := []WorkItem{}
	for rows.Next() {
		x, err := scanWork(rows, now)
		if err != nil {
			rows.Close()
			failErr(w, err)
			return
		}
		items = append(items, x)
	}
	rows.Close()
	g, _ := loadRelationGraph(r.Context(), a.collab.db)
	subs := g.subordinates(p.ID, u.ID)
	visible := []WorkItem{}
	for _, x := range items {
		collabs, _ := workCollaborators(r.Context(), a.collab.db, x.ID)
		ref := workRef{Project: pref, AssigneeID: x.AssigneeID, Subordinate: subs[x.AssigneeID]}
		for _, c := range collabs {
			ref.Collaborator = ref.Collaborator || c == u.ID
		}
		if !z.canWork("work.view", ref) {
			continue
		}
		x.AssigneeName = a.collabDisplayName(r.Context(), x.AssigneeID)
		for _, c := range collabs {
			x.Collaborators = append(x.Collaborators, UserOption{ID: c, Name: a.collabDisplayName(r.Context(), c)})
		}
		visible = append(visible, x)
	}
	page, size := pageParams(r)
	if q.Get("all") == "true" {
		size = 100
		if len(visible) > 0 {
			// 看板需要全部可见卡片；最多 1000 条，超过时仍需筛选。
			size = len(visible)
			if size > 1000 {
				size = 1000
			}
		}
	}
	res := paginate(visible, page, size)
	writeJSON(w, 200, res)
}

func (a *App) getWorkItem(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.view")
	if !ok {
		return
	}
	x, ref, z, err := a.workFor(r, u, r.PathValue("id"), "")
	if err != nil {
		failErr(w, err)
		return
	}
	a.enrichWork(r.Context(), a.collab.db, &x, z, ref)
	writeJSON(w, 200, x)
}

// createWorkItem 在项目事务内分配编号、解析审批人快照、生成提醒并通知负责人。
func (a *App) createWorkItem(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.create")
	if !ok {
		return
	}
	var in struct {
		WorkProjectName string   `json:"workProjectName"` // 必填手填项目名称，最多 80 字
		Title           string   `json:"title"`           // 标题
		Description     string   `json:"description"`     // 描述
		TypeID          string   `json:"typeId"`          // 类型
		Priority        string   `json:"priority"`        // 优先级
		AssigneeID      string   `json:"assigneeId"`      // 负责人，默认本人
		CollaboratorIDs []string `json:"collaboratorIds"` // 协作人
		DeadlineAt      string   `json:"deadlineAt"`      // 截止时间（ISO 8601）
		DeadlineDate    string   `json:"deadlineDate"`    // 只给日期时按项目时区 18:00
	}
	if !decodeLimit(w, r, &in, 256<<10) {
		return
	}
	p, pref, z, err := a.projectFor(r, u, r.PathValue("id"), "work.create")
	if err != nil {
		failErr(w, err)
		return
	}
	if err = ensureProjectWritable(p); err != nil {
		failErr(w, err)
		return
	}
	in.Title, in.Description = strings.TrimSpace(in.Title), strings.TrimSpace(in.Description)
	if in.WorkProjectName, err = validWorkProjectName(in.WorkProjectName); err != nil {
		failErr(w, err)
		return
	}
	if in.AssigneeID == "" {
		in.AssigneeID = u.ID
	}
	if in.Title == "" || utf8.RuneCountInString(in.Title) > 200 || utf8.RuneCountInString(in.Description) > 20000 || !workPriorities[in.Priority] || in.TypeID == "" {
		fail(w, 400, "标题（最多 200 字）、类型、优先级、负责人和截止时间必填，描述最多 20000 字")
		return
	}
	deadline, err := deadlineFromInput(p, in.DeadlineAt, in.DeadlineDate)
	if err != nil {
		failErr(w, err)
		return
	}
	now := a.now()
	if !deadline.After(now) {
		fail(w, 400, "截止时间必须晚于当前时间")
		return
	}
	// 研发默认只能创建给自己；指派他人需要对目标负责人具备分配权限。
	if in.AssigneeID != u.ID {
		g, _ := loadRelationGraph(r.Context(), a.collab.db)
		target := workRef{Project: pref, AssigneeID: in.AssigneeID, Subordinate: g.subordinates(p.ID, u.ID)[in.AssigneeID]}
		if !z.canWork("work.assign", target) {
			fail(w, 403, "当前账号只能创建给自己，指派他人需要分配权限")
			return
		}
	}
	var created WorkItem
	err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		var enabled bool
		if e := tx.QueryRowContext(r.Context(), `SELECT enabled FROM work_types WHERE id = ?`, in.TypeID).Scan(&enabled); e != nil || !enabled {
			return httpError(400, "工作项类型不存在或已停用")
		}
		members := map[string]bool{}
		rows, e := tx.QueryContext(r.Context(), `SELECT user_id FROM project_members WHERE project_id = ? AND left_at IS NULL`, p.ID)
		if e != nil {
			return e
		}
		for rows.Next() {
			var id string
			_ = rows.Scan(&id)
			members[id] = true
		}
		rows.Close()
		if !members[in.AssigneeID] || !a.userActive(r.Context(), in.AssigneeID) {
			return httpError(400, "负责人必须是项目的有效成员")
		}
		for _, c := range in.CollaboratorIDs {
			if !members[c] || c == in.AssigneeID {
				return httpError(400, "协作人必须是项目的其他有效成员")
			}
		}
		var number int
		var acceptance bool
		if e = tx.QueryRowContext(r.Context(), `SELECT next_work_number, acceptance_enabled FROM projects WHERE id = ?`, p.ID).Scan(&number, &acceptance); e != nil {
			return e
		}
		if _, e = tx.ExecContext(r.Context(), `UPDATE projects SET next_work_number = next_work_number + 1 WHERE id = ?`, p.ID); e != nil {
			return e
		}
		approver, e := a.resolveApprover(r.Context(), tx, p.ID, in.AssigneeID)
		if e != nil {
			return e
		}
		id := newID()
		if _, e = tx.ExecContext(r.Context(), `INSERT INTO work_items(id, project_id, number, title, description, type_id, priority, assignee_id, assignee_name, approver_id, approver_name, deadline_at, deadline_version, status, acceptance_enabled, created_at, updated_at, created_by, created_by_name, work_project_name)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,1,'todo',?,?,?,?,?,?)`, id, p.ID, number, in.Title, in.Description, in.TypeID, in.Priority, in.AssigneeID, a.collabDisplayName(r.Context(), in.AssigneeID), nullString(approver), a.collabDisplayName(r.Context(), approver),
			ms(deadline), acceptance, ms(now), ms(now), u.ID, userDisplay(u), in.WorkProjectName); e != nil {
			return e
		}
		if e = rememberWorkProjectName(r.Context(), tx, p.ID, u.ID, in.WorkProjectName, now); e != nil {
			return e
		}
		for _, c := range uniqueStrings(in.CollaboratorIDs) {
			if _, e = tx.ExecContext(r.Context(), `INSERT INTO work_collaborators(work_id, user_id, added_by, added_at) VALUES(?,?,?,?)`, id, c, u.ID, ms(now)); e != nil {
				return e
			}
		}
		if created, e = loadWork(r.Context(), tx, id, now); e != nil {
			return e
		}
		if e = a.scheduleReminders(r.Context(), tx, created, p, now, true); e != nil {
			return e
		}
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "work.create", ResourceKind: "work", ResourceID: id, ProjectID: p.ID,
			After: map[string]any{"key": created.Key, "title": in.Title, "workProjectName": in.WorkProjectName, "assigneeId": in.AssigneeID, "deadlineAt": deadline, "approverId": approver, "acceptance": acceptance}, RequestID: requestID(r)}); e != nil {
			return e
		}
		if in.AssigneeID != u.ID {
			return a.emitEvent(r.Context(), tx, now, notifyEvent{Key: "work.assigned:" + id + ":" + in.AssigneeID, Kind: "work.assigned", ProjectID: p.ID, WorkID: id,
				Title: "新分配工作：" + created.Key, Summary: in.Title + "，截止 " + deadline.In(projectLocation(p)).Format("2006-01-02 15:04"), Recipients: []string{in.AssigneeID}, Urgent: in.Priority == "urgent"})
		}
		return nil
	})
	if err != nil {
		failErr(w, err)
		return
	}
	a.wakeScheduler()
	ref, _ := a.workRefFor(r.Context(), a.collab.db, created, u.ID)
	a.enrichWork(r.Context(), a.collab.db, &created, z, ref)
	resp := map[string]any{"item": created}
	if created.ApproverID == "" {
		resp["approvalWarning"] = "该工作项暂无可用审批人，改期申请与验收提交将被禁用，请项目负责人配置审批链"
	}
	writeJSON(w, 201, resp)
}

func uniqueStrings(in []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, s := range in {
		if s != "" && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

func projectLocation(p Project) *time.Location {
	if loc, err := time.LoadLocation(p.Timezone); err == nil {
		return loc
	}
	return time.UTC
}

// workMutation 是工作项写操作的公共前置：在事务内重新读取并校验项目可写、版本与能力。
func (a *App) workMutation(r *http.Request, tx *sql.Tx, u User, id, perm string, expectedVersion int64, now time.Time) (WorkItem, Project, *authz, workRef, error) {
	x, err := loadWork(r.Context(), tx, id, now)
	if err != nil {
		return x, Project{}, nil, workRef{}, err
	}
	z, err := a.loadAuthzQT(r.Context(), tx, u.ID)
	if err != nil {
		return x, Project{}, nil, workRef{}, err
	}
	ref, err := a.workRefFor(r.Context(), tx, x, u.ID)
	if err != nil {
		return x, Project{}, z, ref, err
	}
	if !z.canWork("work.view", ref) {
		return x, Project{}, z, ref, errNotFound
	}
	if perm != "" && !z.canWork(perm, ref) {
		return x, Project{}, z, ref, httpError(403, "当前账号没有此操作权限")
	}
	p, err := loadProject(r.Context(), tx, x.ProjectID)
	if err != nil {
		return x, p, z, ref, err
	}
	if err = ensureProjectWritable(p); err != nil {
		return x, p, z, ref, err
	}
	if expectedVersion != 0 && x.Version != expectedVersion {
		return x, p, z, ref, httpError(409, "工作项已被他人修改，请刷新后重试")
	}
	return x, p, z, ref, nil
}

// bumpWork 更新工作项版本，返回影响行数校验并发。
func bumpWork(r *http.Request, tx *sql.Tx, id string, version int64, now time.Time, set string, args ...any) error {
	all := append(append([]any{}, args...), ms(now), id, version)
	res, err := tx.ExecContext(r.Context(), `UPDATE work_items SET `+set+`, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?`, all...)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return httpError(409, "工作项已被他人修改，请刷新后重试")
	}
	return nil
}

// patchWorkItem 普通编辑白名单：手填项目名称、标题、描述、类型、优先级。截止时间、所属项目、审批人、贡献等受控字段不在白名单内，提交即被拒绝。
func (a *App) patchWorkItem(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.edit")
	if !ok {
		return
	}
	var in struct {
		ExpectedVersion int64   `json:"expectedVersion"` // 乐观锁版本
		WorkProjectName *string `json:"workProjectName"` // 手填项目名称，不改变所属项目
		Title           *string `json:"title"`           // 标题
		Description     *string `json:"description"`     // 描述
		TypeID          *string `json:"typeId"`          // 类型
		Priority        *string `json:"priority"`        // 优先级
	}
	if !decodeLimit(w, r, &in, 256<<10) {
		return
	}
	a.mutateWork(w, r, u, "work.edit", in.ExpectedVersion, func(tx *sql.Tx, x WorkItem, p Project, now time.Time) error {
		next := x
		if in.WorkProjectName != nil {
			var err error
			if next.WorkProjectName, err = validWorkProjectName(*in.WorkProjectName); err != nil {
				return err
			}
		}
		if in.Title != nil {
			next.Title = strings.TrimSpace(*in.Title)
		}
		if in.Description != nil {
			next.Description = strings.TrimSpace(*in.Description)
		}
		if in.TypeID != nil {
			next.TypeID = *in.TypeID
			var enabled bool
			if e := tx.QueryRowContext(r.Context(), `SELECT enabled FROM work_types WHERE id = ?`, next.TypeID).Scan(&enabled); e != nil || (!enabled && next.TypeID != x.TypeID) {
				return httpError(400, "工作项类型不存在或已停用")
			}
		}
		if in.Priority != nil {
			next.Priority = *in.Priority
		}
		if next.Title == "" || utf8.RuneCountInString(next.Title) > 200 || utf8.RuneCountInString(next.Description) > 20000 || !workPriorities[next.Priority] {
			return httpError(400, "标题必填且最多 200 字，描述最多 20000 字，优先级需有效")
		}
		if x.Status == "done" || x.Status == "cancelled" {
			return httpError(409, "已完成或已取消的工作项不能编辑")
		}
		if e := bumpWork(r, tx, x.ID, x.Version, now, `title = ?, description = ?, type_id = ?, priority = ?, work_project_name = ?`, next.Title, next.Description, next.TypeID, next.Priority, next.WorkProjectName); e != nil {
			return e
		}
		if in.WorkProjectName != nil {
			if err := rememberWorkProjectName(r.Context(), tx, p.ID, u.ID, next.WorkProjectName, now); err != nil {
				return err
			}
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "work.update", ResourceKind: "work", ResourceID: x.ID, ProjectID: x.ProjectID,
			Before: map[string]any{"title": x.Title, "workProjectName": x.WorkProjectName, "typeId": x.TypeID, "priority": x.Priority}, After: map[string]any{"title": next.Title, "workProjectName": next.WorkProjectName, "typeId": next.TypeID, "priority": next.Priority}, RequestID: requestID(r)})
	})
}

// mutateWork 执行通用工作项写事务并返回最新详情。
func (a *App) mutateWork(w http.ResponseWriter, r *http.Request, u User, perm string, expectedVersion int64, fn func(tx *sql.Tx, x WorkItem, p Project, now time.Time) error) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	id := r.PathValue("id")
	now := a.now()
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		x, p, _, _, e := a.workMutation(r, tx, u, id, perm, expectedVersion, now)
		if e != nil {
			return e
		}
		return fn(tx, x, p, now)
	})
	if err != nil {
		failProgress(w, err)
		return
	}
	a.wakeScheduler()
	a.respondWork(w, r, u, id)
}

func (a *App) respondWork(w http.ResponseWriter, r *http.Request, u User, id string) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	x, ref, z, err := a.workFor(r, u, id, "")
	if err != nil {
		// 操作后失去可见范围（例如转交给他人）时返回最小结果，不暴露详情。
		writeJSON(w, 200, map[string]any{"id": id, "visible": false})
		return
	}
	a.enrichWork(r.Context(), a.collab.db, &x, z, ref)
	writeJSON(w, 200, x)
}

// setCollaborators 维护协作人，协作人必须是项目有效成员。
func (a *App) setCollaborators(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.edit")
	if !ok {
		return
	}
	var in struct {
		ExpectedVersion int64    `json:"expectedVersion"` // 乐观锁版本
		UserIDs         []string `json:"userIds"`         // 协作人集合
	}
	if !decode(w, r, &in) {
		return
	}
	a.mutateWork(w, r, u, "work.edit", in.ExpectedVersion, func(tx *sql.Tx, x WorkItem, p Project, now time.Time) error {
		before, _ := workCollaborators(r.Context(), tx, x.ID)
		ids := uniqueStrings(in.UserIDs)
		for _, c := range ids {
			var n int
			_ = tx.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM project_members WHERE project_id = ? AND user_id = ? AND left_at IS NULL`, x.ProjectID, c).Scan(&n)
			if n == 0 || c == x.AssigneeID {
				return httpError(400, "协作人必须是项目的其他有效成员")
			}
		}
		if _, e := tx.ExecContext(r.Context(), `DELETE FROM work_collaborators WHERE work_id = ?`, x.ID); e != nil {
			return e
		}
		for _, c := range ids {
			if _, e := tx.ExecContext(r.Context(), `INSERT INTO work_collaborators(work_id, user_id, added_by, added_at) VALUES(?,?,?,?)`, x.ID, c, u.ID, ms(now)); e != nil {
				return e
			}
		}
		if e := bumpWork(r, tx, x.ID, x.Version, now, `version = version`); e != nil {
			return e
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "work.collaborators", ResourceKind: "work", ResourceID: x.ID, ProjectID: x.ProjectID, Before: before, After: ids, RequestID: requestID(r)})
	})
}

// assignWork 转交负责人：失效待处理改期申请、重新解析审批人快照、通知新旧负责人。
func (a *App) assignWork(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.assign")
	if !ok {
		return
	}
	var in struct {
		AssigneeID      string `json:"assigneeId"`      // 新负责人
		Reason          string `json:"reason"`          // 转交说明
		ExpectedVersion int64  `json:"expectedVersion"` // 乐观锁版本
	}
	if !decode(w, r, &in) {
		return
	}
	reason, err := validReason(in.Reason, false)
	if err != nil {
		failErr(w, err)
		return
	}
	a.mutateWork(w, r, u, "work.assign", in.ExpectedVersion, func(tx *sql.Tx, x WorkItem, p Project, now time.Time) error {
		if in.AssigneeID == "" || in.AssigneeID == x.AssigneeID {
			return httpError(400, "请选择新的负责人")
		}
		if x.Status == "done" || x.Status == "cancelled" {
			return httpError(409, "已完成或已取消的工作项不能转交")
		}
		if x.Status == "pending_acceptance" {
			return httpError(409, "待验收期间不能转交，请先撤回或处理验收")
		}
		z, e := a.loadAuthzQT(r.Context(), tx, u.ID)
		if e != nil {
			return e
		}
		pref, _ := a.projectRefFor(r.Context(), tx, x.ProjectID, u.ID)
		g, _ := loadRelationGraph(r.Context(), tx)
		if !z.canWork("work.assign", workRef{Project: pref, AssigneeID: in.AssigneeID, Subordinate: g.subordinates(x.ProjectID, u.ID)[in.AssigneeID]}) {
			return httpError(403, "不能把工作项分配给授权范围外的成员")
		}
		var n int
		_ = tx.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM project_members WHERE project_id = ? AND user_id = ? AND left_at IS NULL`, x.ProjectID, in.AssigneeID).Scan(&n)
		if n == 0 || !a.userActive(r.Context(), in.AssigneeID) {
			return httpError(400, "新负责人必须是项目的有效成员")
		}
		// 负责人变化时待处理改期申请失效，由新负责人重新申请。
		if _, e = tx.ExecContext(r.Context(), `UPDATE deadline_requests SET status = 'expired', decision_reason = '负责人已变更，申请失效', decided_at = ?, updated_at = ?, version = version + 1 WHERE work_id = ? AND status = 'pending'`, ms(now), ms(now), x.ID); e != nil {
			return e
		}
		approver, e := a.resolveApprover(r.Context(), tx, x.ProjectID, in.AssigneeID)
		if e != nil {
			return e
		}
		if _, e = tx.ExecContext(r.Context(), `DELETE FROM work_collaborators WHERE work_id = ? AND user_id = ?`, x.ID, in.AssigneeID); e != nil {
			return e
		}
		if e = bumpWork(r, tx, x.ID, x.Version, now, `assignee_id = ?, assignee_name = ?, approver_id = ?, approver_name = ?`, in.AssigneeID, a.collabDisplayName(r.Context(), in.AssigneeID), nullString(approver), a.collabDisplayName(r.Context(), approver)); e != nil {
			return e
		}
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "work.assign", ResourceKind: "work", ResourceID: x.ID, ProjectID: x.ProjectID,
			Before: map[string]string{"assigneeId": x.AssigneeID, "approverId": x.ApproverID}, After: map[string]string{"assigneeId": in.AssigneeID, "approverId": approver}, Reason: reason, RequestID: requestID(r)}); e != nil {
			return e
		}
		key := "work.assigned:" + x.ID + ":" + in.AssigneeID + ":" + fmt.Sprint(x.Version)
		if e = a.emitEvent(r.Context(), tx, now, notifyEvent{Key: key, Kind: "work.assigned", ProjectID: x.ProjectID, WorkID: x.ID, Title: "工作已转交给您：" + x.Key, Summary: x.Title, Recipients: []string{in.AssigneeID}, Urgent: x.Priority == "urgent"}); e != nil {
			return e
		}
		if x.AssigneeID != u.ID {
			return a.emitEvent(r.Context(), tx, now, notifyEvent{Key: "work.transferred:" + x.ID + ":" + x.AssigneeID + ":" + fmt.Sprint(x.Version), Kind: "work.transferred", ProjectID: x.ProjectID, WorkID: x.ID, Title: "您的工作已转交他人：" + x.Key, Summary: x.Title + " 已转交给 " + a.collabDisplayName(r.Context(), in.AssigneeID), Recipients: []string{x.AssigneeID}})
		}
		return nil
	})
}

// transitionWork 普通流转：开始、阻塞、恢复。完成、取消、重开、改期均使用专用接口。
func (a *App) transitionWork(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.transition")
	if !ok {
		return
	}
	var in struct {
		To              string `json:"to"`              // 目标状态：in_progress 或 blocked
		Reason          string `json:"reason"`          // 阻塞原因，进入阻塞时必填
		ExpectedVersion int64  `json:"expectedVersion"` // 乐观锁版本
	}
	if !decode(w, r, &in) {
		return
	}
	a.mutateWork(w, r, u, "work.transition", in.ExpectedVersion, func(tx *sql.Tx, x WorkItem, p Project, now time.Time) error {
		allowed := map[string]map[string]bool{"todo": {"in_progress": true}, "in_progress": {"blocked": true}, "blocked": {"in_progress": true}}
		if !allowed[x.Status][in.To] {
			return httpError(409, "不允许从当前状态直接流转到目标状态；完成、取消、重开与验收请使用对应操作")
		}
		reason, e := validReason(in.Reason, in.To == "blocked")
		if e != nil {
			return e
		}
		blocked := ""
		if in.To == "blocked" {
			blocked = reason
		}
		if e = bumpWork(r, tx, x.ID, x.Version, now, `status = ?, blocked_reason = ?`, in.To, blocked); e != nil {
			return e
		}
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "work.transition", ResourceKind: "work", ResourceID: x.ID, ProjectID: x.ProjectID, Before: x.Status, After: in.To, Reason: reason, RequestID: requestID(r)}); e != nil {
			return e
		}
		if in.To == "blocked" {
			g, _ := loadRelationGraph(r.Context(), tx)
			return a.emitEvent(r.Context(), tx, now, notifyEvent{Key: "work.blocked:" + x.ID + ":" + fmt.Sprint(x.Version), Kind: "work.blocked", ProjectID: x.ProjectID, WorkID: x.ID,
				Title: "工作阻塞：" + x.Key, Summary: x.Title + "，原因：" + reason, Recipients: []string{g.manager(x.ProjectID, x.AssigneeID), p.OwnerID}, Exclude: u.ID})
		}
		return nil
	})
}

// completeWork 提交完成：贡献值必填且没有默认值；直接完成模式在同一事务写状态、流水、审计与通知，验收模式只保存拟贡献。
func (a *App) completeWork(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.complete")
	if !ok {
		return
	}
	var in struct {
		ContributionBp  *int   `json:"contributionBp"`  // 本次增加的进度 bp，必填
		Note            string `json:"note"`            // 完成说明，必填
		ZeroReason      string `json:"zeroReason"`      // 贡献为 0 时的原因
		ExpectedVersion int64  `json:"expectedVersion"` // 乐观锁版本
	}
	if !decode(w, r, &in) {
		return
	}
	if in.ContributionBp == nil {
		fail(w, 400, "请填写本次增加的百分点，没有默认值")
		return
	}
	bp := *in.ContributionBp
	note, err := validReason(in.Note, true)
	if err != nil {
		fail(w, 400, "完成说明必填，最多 2000 字")
		return
	}
	zero, err := validReason(in.ZeroReason, bp == 0)
	if err != nil {
		fail(w, 400, "贡献为 0.00 时必须说明不增加进度的原因")
		return
	}
	if bp < 0 || bp > maxBp {
		fail(w, 400, "贡献需在 0.00 至 100.00 个百分点之间")
		return
	}
	idem, err := requestIdempotency(r, u.ID, "work.complete", in)
	if err != nil {
		failErr(w, err)
		return
	}
	id := r.PathValue("id")
	a.runIdempotent(w, r, idem, func(tx *sql.Tx, now time.Time) (any, error) {
		x, p, z, _, e := a.workMutation(r, tx, u, id, "work.complete", in.ExpectedVersion, now)
		if e != nil {
			return nil, e
		}
		if x.Status != "in_progress" {
			return nil, httpError(409, "只有进行中的工作项可以提交完成；阻塞状态请先恢复进行中")
		}
		if x.AssigneeID != u.ID && !z.workScopeAll("work.complete", projectRef{ID: p.ID, OwnerID: p.OwnerID, Member: true}) {
			return nil, httpError(403, "只能完成本人负责的工作项")
		}
		reason := note
		if bp == 0 {
			reason = note + "（不增加进度原因：" + zero + "）"
		}
		cycle := x.CompletionCycle + 1
		var current int
		_ = tx.QueryRowContext(r.Context(), `SELECT current_bp FROM projects WHERE id = ?`, p.ID).Scan(&current)
		if current+bp > maxBp {
			return nil, newProgressConflict(current)
		}
		if x.AcceptanceEnabled {
			// 验收模式：只保存拟贡献，审批人不能是提交人本人。
			if x.ApproverID == "" || !a.approverEligible(r.Context(), tx, p.ID, x.ApproverID, u.ID, "work.accept") || x.ApproverID == x.AssigneeID {
				return nil, httpError(409, "当前没有可用的独立验收人，请联系项目负责人移交审批人后再提交")
			}
			if _, e = tx.ExecContext(r.Context(), `INSERT INTO work_acceptances(id, work_id, cycle, submitter_id, submitter_name, approver_id, approver_name, proposed_bp, note, status, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,'pending',?,?)`,
				newID(), x.ID, cycle, u.ID, userDisplay(u), x.ApproverID, a.collabDisplayName(r.Context(), x.ApproverID), bp, reason, ms(now), ms(now)); e != nil {
				if strings.Contains(e.Error(), "UNIQUE") {
					return nil, httpError(409, "已有待验收的提交")
				}
				return nil, e
			}
			if e = bumpWork(r, tx, x.ID, x.Version, now, `status = 'pending_acceptance', proposed_bp = ?, completion_cycle = ?, completion_note = ?`, bp, cycle, reason); e != nil {
				return nil, e
			}
			if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "work.submit_acceptance", ResourceKind: "work", ResourceID: x.ID, ProjectID: p.ID, After: map[string]any{"proposedBp": bp, "cycle": cycle}, Reason: reason, RequestID: requestID(r)}); e != nil {
				return nil, e
			}
			if e = a.emitEvent(r.Context(), tx, now, notifyEvent{Key: fmt.Sprintf("acceptance.submitted:%s:%d", x.ID, cycle), Kind: "work.acceptance.submitted", ProjectID: p.ID, WorkID: x.ID,
				Title: "待您验收：" + x.Key, Summary: fmt.Sprintf("%s，拟增加 %s", x.Title, formatBp(bp)), Recipients: []string{x.ApproverID}}); e != nil {
				return nil, e
			}
			return map[string]any{"status": "pending_acceptance", "proposedBp": bp, "cycle": cycle}, nil
		}
		before, after, status, e := a.finishCompletionTx(r, tx, now, x, p, u, bp, cycle, reason)
		if e != nil {
			return nil, e
		}
		return map[string]any{"status": "done", "beforeBp": before, "afterBp": after, "projectStatus": status, "cycle": cycle}, nil
	})
}

// finishCompletionTx 写入正式完成：状态、贡献流水、改期申请失效、提醒停止、审计与通知在同一事务。
func (a *App) finishCompletionTx(r *http.Request, tx *sql.Tx, now time.Time, x WorkItem, p Project, actor User, bp, cycle int, note string) (int, int, string, error) {
	before, after, status, err := applyProgressTx(r.Context(), tx, now, progressChange{ProjectID: p.ID, WorkID: x.ID, Kind: "completion", Delta: bp, Cycle: cycle, Reason: note, Actor: actor})
	if err != nil {
		return 0, 0, "", err
	}
	if err = bumpWork(r, tx, x.ID, x.Version, now, `status = 'done', proposed_bp = NULL, completion_cycle = ?, completion_note = ?, completed_at = ?, completed_deadline_at = deadline_at, blocked_reason = ''`, cycle, note, ms(now)); err != nil {
		return 0, 0, "", err
	}
	if _, err = tx.ExecContext(r.Context(), `UPDATE deadline_requests SET status = 'expired', decision_reason = '工作项已完成，申请自动失效', decided_at = ?, updated_at = ?, version = version + 1 WHERE work_id = ? AND status = 'pending'`, ms(now), ms(now), x.ID); err != nil {
		return 0, 0, "", err
	}
	if err = voidReminders(r.Context(), tx, x.ID, now); err != nil {
		return 0, 0, "", err
	}
	if err = writeAudit(r.Context(), tx, now, auditEntry{ActorID: actor.ID, ActorName: userDisplay(actor), Action: "work.complete", ResourceKind: "work", ResourceID: x.ID, ProjectID: p.ID, Before: before, After: map[string]any{"projectBp": after, "contributionBp": bp, "cycle": cycle}, Reason: note, RequestID: requestID(r)}); err != nil {
		return 0, 0, "", err
	}
	g, _ := loadRelationGraph(r.Context(), tx)
	if err = a.emitEvent(r.Context(), tx, now, notifyEvent{Key: fmt.Sprintf("work.completed:%s:%d", x.ID, cycle), Kind: "work.completed", ProjectID: p.ID, WorkID: x.ID,
		Title: "工作已完成：" + x.Key, Summary: fmt.Sprintf("%s，贡献 %s，项目进度 %s → %s", x.Title, formatBp(bp), formatBp(before), formatBp(after)), Recipients: []string{g.manager(p.ID, x.AssigneeID)}, Exclude: actor.ID}); err != nil {
		return 0, 0, "", err
	}
	return before, after, status, a.projectFullEvent(r.Context(), tx, now, p, status)
}

// reopenWork 重新打开已完成工作项：同一事务冲回该批次贡献并恢复进行中。
func (a *App) reopenWork(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.reopen")
	if !ok {
		return
	}
	var in struct {
		Reason          string `json:"reason"`          // 重新打开原因
		ExpectedVersion int64  `json:"expectedVersion"` // 乐观锁版本
	}
	if !decode(w, r, &in) {
		return
	}
	reason, err := validReason(in.Reason, true)
	if err != nil {
		failErr(w, err)
		return
	}
	idem, err := requestIdempotency(r, u.ID, "work.reopen", in)
	if err != nil {
		failErr(w, err)
		return
	}
	id := r.PathValue("id")
	a.runIdempotent(w, r, idem, func(tx *sql.Tx, now time.Time) (any, error) {
		x, p, _, _, e := a.workMutation(r, tx, u, id, "work.reopen", in.ExpectedVersion, now)
		if e != nil {
			return nil, e
		}
		if x.Status != "done" {
			return nil, httpError(409, "只有已完成的工作项可以重新打开")
		}
		delta, status, e := reverseCompletionTx(r.Context(), tx, now, p.ID, x.ID, x.CompletionCycle, "重新打开："+reason, u)
		if e != nil {
			return nil, e
		}
		if e = bumpWork(r, tx, x.ID, x.Version, now, `status = 'in_progress', completed_at = NULL, completed_deadline_at = NULL, status_reason = ?`, reason); e != nil {
			return nil, e
		}
		x.Status = "in_progress"
		if e = a.scheduleReminders(r.Context(), tx, x, p, now, false); e != nil {
			return nil, e
		}
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "work.reopen", ResourceKind: "work", ResourceID: x.ID, ProjectID: p.ID, Before: map[string]any{"contributionBp": delta, "cycle": x.CompletionCycle}, Reason: reason, RequestID: requestID(r)}); e != nil {
			return nil, e
		}
		if e = a.emitEvent(r.Context(), tx, now, notifyEvent{Key: fmt.Sprintf("progress.reversed:%s:%d", x.ID, x.CompletionCycle), Kind: "progress.reversed", ProjectID: p.ID, WorkID: x.ID,
			Title: "进度冲回：" + x.Key, Summary: fmt.Sprintf("%s 重新打开，冲回 %s，原因：%s", x.Title, formatBp(delta), reason), Recipients: []string{p.OwnerID, x.AssigneeID}, Exclude: u.ID}); e != nil {
			return nil, e
		}
		return map[string]any{"status": "in_progress", "reversedBp": delta, "projectStatus": status}, nil
	})
}

// cancelWork 取消工作项：原因必填；已完成的先冲回贡献，待处理改期申请失效、提醒停止。
func (a *App) cancelWork(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.cancel")
	if !ok {
		return
	}
	var in struct {
		Reason          string `json:"reason"`          // 取消原因
		ExpectedVersion int64  `json:"expectedVersion"` // 乐观锁版本
	}
	if !decode(w, r, &in) {
		return
	}
	reason, err := validReason(in.Reason, true)
	if err != nil {
		failErr(w, err)
		return
	}
	idem, err := requestIdempotency(r, u.ID, "work.cancel", in)
	if err != nil {
		failErr(w, err)
		return
	}
	id := r.PathValue("id")
	a.runIdempotent(w, r, idem, func(tx *sql.Tx, now time.Time) (any, error) {
		x, p, _, _, e := a.workMutation(r, tx, u, id, "work.cancel", in.ExpectedVersion, now)
		if e != nil {
			return nil, e
		}
		if x.Status == "cancelled" {
			return nil, httpError(409, "工作项已取消")
		}
		if x.Status == "pending_acceptance" {
			return nil, httpError(409, "待验收期间不能取消，请先撤回或处理验收")
		}
		reversed := 0
		if x.Status == "done" {
			if reversed, _, e = reverseCompletionTx(r.Context(), tx, now, p.ID, x.ID, x.CompletionCycle, "取消："+reason, u); e != nil {
				return nil, e
			}
		}
		if e = bumpWork(r, tx, x.ID, x.Version, now, `status = 'cancelled', status_reason = ?, blocked_reason = ''`, reason); e != nil {
			return nil, e
		}
		if _, e = tx.ExecContext(r.Context(), `UPDATE deadline_requests SET status = 'expired', decision_reason = '工作项已取消，申请自动失效', decided_at = ?, updated_at = ?, version = version + 1 WHERE work_id = ? AND status = 'pending'`, ms(now), ms(now), x.ID); e != nil {
			return nil, e
		}
		if e = voidReminders(r.Context(), tx, x.ID, now); e != nil {
			return nil, e
		}
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "work.cancel", ResourceKind: "work", ResourceID: x.ID, ProjectID: p.ID, Before: x.Status, After: map[string]any{"status": "cancelled", "reversedBp": reversed}, Reason: reason, RequestID: requestID(r)}); e != nil {
			return nil, e
		}
		if reversed > 0 || x.Status == "done" {
			if e = a.emitEvent(r.Context(), tx, now, notifyEvent{Key: fmt.Sprintf("progress.reversed:%s:%d", x.ID, x.CompletionCycle), Kind: "progress.reversed", ProjectID: p.ID, WorkID: x.ID,
				Title: "进度冲回：" + x.Key, Summary: fmt.Sprintf("%s 已取消，冲回 %s", x.Title, formatBp(reversed)), Recipients: []string{p.OwnerID, x.AssigneeID}, Exclude: u.ID}); e != nil {
				return nil, e
			}
		}
		return map[string]any{"status": "cancelled", "reversedBp": reversed}, nil
	})
}

// restoreWork 从已取消恢复为待开始，不恢复旧贡献。
func (a *App) restoreWork(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.cancel")
	if !ok {
		return
	}
	var in struct {
		Reason          string `json:"reason"`          // 恢复原因
		ExpectedVersion int64  `json:"expectedVersion"` // 乐观锁版本
	}
	if !decode(w, r, &in) {
		return
	}
	reason, err := validReason(in.Reason, true)
	if err != nil {
		failErr(w, err)
		return
	}
	a.mutateWork(w, r, u, "work.cancel", in.ExpectedVersion, func(tx *sql.Tx, x WorkItem, p Project, now time.Time) error {
		if x.Status != "cancelled" {
			return httpError(409, "只有已取消的工作项可以恢复")
		}
		if e := bumpWork(r, tx, x.ID, x.Version, now, `status = 'todo', status_reason = ?, completed_at = NULL, completed_deadline_at = NULL`, reason); e != nil {
			return e
		}
		x.Status = "todo"
		if e := a.scheduleReminders(r.Context(), tx, x, p, now, false); e != nil {
			return e
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "work.restore", ResourceKind: "work", ResourceID: x.ID, ProjectID: p.ID, Before: "cancelled", After: "todo", Reason: reason, RequestID: requestID(r)})
	})
}

// copyWorkItem 复制工作项：生成新编号与待开始状态，不复制贡献、审批与历史。
func (a *App) copyWorkItem(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.create")
	if !ok {
		return
	}
	var in struct {
		DeadlineAt   string `json:"deadlineAt"`   // 新截止时间
		DeadlineDate string `json:"deadlineDate"` // 新截止日期
	}
	if !decode(w, r, &in) {
		return
	}
	src, ref, z, err := a.workFor(r, u, r.PathValue("id"), "")
	if err != nil {
		failErr(w, err)
		return
	}
	if !z.canProject("work.create", ref.Project) {
		fail(w, 403, "当前账号没有此操作权限")
		return
	}
	p, err := loadProject(r.Context(), a.collab.db, src.ProjectID)
	if err != nil {
		failErr(w, err)
		return
	}
	deadline, err := deadlineFromInput(p, in.DeadlineAt, in.DeadlineDate)
	if err != nil {
		failErr(w, err)
		return
	}
	if !deadline.After(a.now()) {
		fail(w, 400, "截止时间必须晚于当前时间")
		return
	}
	assignee := u.ID
	if z.canWork("work.assign", workRef{Project: ref.Project, AssigneeID: src.AssigneeID}) {
		assignee = src.AssigneeID
	}
	body := fmt.Sprintf(`{"title":%q,"description":%q,"typeId":%q,"priority":%q,"assigneeId":%q,"deadlineAt":%q}`, src.Title, src.Description, src.TypeID, src.Priority, assignee, deadline.Format(time.RFC3339))
	r2 := r.Clone(r.Context())
	r2.Body = io.NopCloser(strings.NewReader(body))
	r2.SetPathValue("id", src.ProjectID)
	a.createWorkItem(w, r2)
}

// WorkType 是工作项类型。
type WorkType struct {
	ID        string `json:"id"`        // 类型编号
	Code      string `json:"code"`      // 类型编码
	Name      string `json:"name"`      // 名称
	Enabled   bool   `json:"enabled"`   // 是否可选
	SortOrder int    `json:"sortOrder"` // 排序
	Version   int64  `json:"version"`   // 版本
}

func (a *App) listWorkTypes(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	if _, ok := a.require(w, r, "work.view"); !ok {
		return
	}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT id, code, name, enabled, sort_order, version FROM work_types ORDER BY sort_order, code`)
	if err != nil {
		failErr(w, err)
		return
	}
	defer rows.Close()
	out := []WorkType{}
	for rows.Next() {
		var t WorkType
		_ = rows.Scan(&t.ID, &t.Code, &t.Name, &t.Enabled, &t.SortOrder, &t.Version)
		out = append(out, t)
	}
	writeJSON(w, 200, out)
}

// saveWorkType 新增或维护类型；已有工作项保留类型历史，停用只影响新建选用。
func (a *App) saveWorkType(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "work.types.manage")
	if !ok {
		return
	}
	var in WorkType
	if !decode(w, r, &in) {
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	id := r.PathValue("id")
	if in.Name == "" || utf8.RuneCountInString(in.Name) > 20 || (id == "" && !roleCodePattern.MatchString(in.Code)) {
		fail(w, 400, "类型名称 1–20 字，编码需小写字母开头")
		return
	}
	now := a.now()
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		if id == "" {
			id = newID()
			if _, e := tx.ExecContext(r.Context(), `INSERT INTO work_types(id, code, name, enabled, sort_order, created_at, updated_at, created_by) VALUES(?,?,?,1,?,?,?,?)`, id, in.Code, in.Name, in.SortOrder, ms(now), ms(now), u.ID); e != nil {
				if strings.Contains(e.Error(), "UNIQUE") {
					return httpError(409, "类型编码已存在")
				}
				return e
			}
		} else {
			res, e := tx.ExecContext(r.Context(), `UPDATE work_types SET name = ?, enabled = ?, sort_order = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?`, in.Name, in.Enabled, in.SortOrder, ms(now), id, in.Version)
			if e != nil {
				return e
			}
			if n, _ := res.RowsAffected(); n == 0 {
				return httpError(409, "类型已被修改或不存在，请刷新后重试")
			}
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "work_type.save", ResourceKind: "work_type", ResourceID: id, After: in, RequestID: requestID(r)})
	})
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]string{"id": id})
}

// sortWorkByDeadline 稳定排序：截止时间升序，编号升序。
func sortWorkByDeadline(items []WorkItem) {
	sort.SliceStable(items, func(i, j int) bool {
		if !items[i].DeadlineAt.Equal(items[j].DeadlineAt) {
			return items[i].DeadlineAt.Before(items[j].DeadlineAt)
		}
		return items[i].Key < items[j].Key
	})
}
