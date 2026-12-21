// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
	_ "time/tzdata" // 内嵌时区数据，Windows 与精简容器均可解析项目时区
	"unicode/utf8"
)

var projectCodePattern = regexp.MustCompile(`^[A-Z][A-Z0-9]{1,11}$`)

// ReminderPolicy 是项目提醒规则；所有时刻按项目时区计算，数据库保存 UTC 绝对时间。
type ReminderPolicy struct {
	Version           int    `json:"version"`           // 规则版本，修改时递增
	AdvanceHours      int    `json:"advanceHours"`      // 截止前提前提醒的小时数，0 表示不提前提醒
	DailyTime         string `json:"dailyTime"`         // 截止当天及逾期每日提醒时刻 HH:MM
	OverdueEveryDays  int    `json:"overdueEveryDays"`  // 逾期后每隔几天提醒一次，0 表示不重复
	QuietStart        string `json:"quietStart"`        // 外部渠道免打扰开始 HH:MM
	QuietEnd          string `json:"quietEnd"`          // 外部渠道免打扰结束 HH:MM
	UrgentBypassQuiet bool   `json:"urgentBypassQuiet"` // 紧急事项是否不受免打扰限制
	Paused            bool   `json:"paused"`            // 是否显式停止提醒（需记审计）
}

func defaultReminderPolicy() ReminderPolicy {
	return ReminderPolicy{Version: 1, AdvanceHours: 24, DailyTime: "09:00", OverdueEveryDays: 1, QuietStart: "22:00", QuietEnd: "08:00"}
}

var clockPattern = regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)

func (p ReminderPolicy) valid() bool {
	return p.AdvanceHours >= 0 && p.AdvanceHours <= 720 && p.OverdueEveryDays >= 0 && p.OverdueEveryDays <= 30 &&
		clockPattern.MatchString(p.DailyTime) && clockPattern.MatchString(p.QuietStart) && clockPattern.MatchString(p.QuietEnd)
}

// Project 是项目接口结构；进度字段单位为 bp。
type Project struct {
	ID                   string          `json:"id"`                   // 项目编号
	Code                 string          `json:"code"`                 // 唯一项目编码
	Name                 string          `json:"name"`                 // 名称
	Description          string          `json:"description"`          // 简介
	OwnerID              string          `json:"ownerId"`              // 负责人
	OwnerName            string          `json:"ownerName"`            // 负责人姓名
	FallbackApproverID   string          `json:"fallbackApproverId"`   // 兜底审批人
	FallbackApproverName string          `json:"fallbackApproverName"` // 兜底审批人姓名
	StartDate            string          `json:"startDate"`            // 计划开始日期
	EndDate              string          `json:"endDate"`              // 计划结束日期
	Timezone             string          `json:"timezone"`             // 时区
	InitialBp            int             `json:"initialBp"`            // 初始进度
	CurrentBp            int             `json:"currentBp"`            // 当前进度
	Status               string          `json:"status"`               // 项目状态
	ArchivedAt           *time.Time      `json:"archivedAt,omitempty"` // 归档时间
	AcceptanceEnabled    bool            `json:"acceptanceEnabled"`    // 新工作项默认验收模式
	ReminderPolicy       ReminderPolicy  `json:"reminderPolicy"`       // 提醒规则
	CreatedAt            time.Time       `json:"createdAt"`            // 创建时间
	UpdatedAt            time.Time       `json:"updatedAt"`            // 修改时间
	CreatedBy            string          `json:"createdBy"`            // 创建人
	CreatedByName        string          `json:"createdByName"`        // 创建人姓名
	Version              int64           `json:"version"`              // 乐观锁版本
	VisibleWork          int             `json:"visibleWork"`          // 当前可见范围内工作项数
	VisibleOpen          int             `json:"visibleOpen"`          // 当前可见范围内未完成数
	VisibleOverdue       int             `json:"visibleOverdue"`       // 当前可见范围内逾期数
	Capabilities         map[string]bool `json:"capabilities"`         // 当前账号在该项目内的能力
}

const projectColumns = `id, code, name, description, owner_id, owner_name, COALESCE(fallback_approver_id,''), COALESCE(start_date,''), end_date, timezone, initial_bp, current_bp, status, archived_at, acceptance_enabled, reminder_policy, created_at, updated_at, created_by, created_by_name, version`

func scanProject(row interface{ Scan(...any) error }) (Project, error) {
	var p Project
	var archived sql.NullInt64
	var policy string
	var created, updated int64
	err := row.Scan(&p.ID, &p.Code, &p.Name, &p.Description, &p.OwnerID, &p.OwnerName, &p.FallbackApproverID, &p.StartDate, &p.EndDate, &p.Timezone,
		&p.InitialBp, &p.CurrentBp, &p.Status, &archived, &p.AcceptanceEnabled, &policy, &created, &updated, &p.CreatedBy, &p.CreatedByName, &p.Version)
	if err != nil {
		return p, err
	}
	p.ArchivedAt = timePtr(archived)
	p.CreatedAt, p.UpdatedAt = fromMS(created), fromMS(updated)
	p.ReminderPolicy = defaultReminderPolicy()
	_ = json.Unmarshal([]byte(policy), &p.ReminderPolicy)
	return p, nil
}

func loadProject(ctx context.Context, q queryer, id string) (Project, error) {
	p, err := scanProject(q.QueryRowContext(ctx, `SELECT `+projectColumns+` FROM projects WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return p, errNotFound
	}
	return p, err
}

// projectRefFor 读取判断项目授权所需的事实。
func (a *App) projectRefFor(ctx context.Context, q queryer, projectID, userID string) (projectRef, error) {
	ref := projectRef{ID: projectID}
	if err := q.QueryRowContext(ctx, `SELECT owner_id FROM projects WHERE id = ?`, projectID).Scan(&ref.OwnerID); err != nil {
		return ref, errNotFound
	}
	var n int
	_ = q.QueryRowContext(ctx, `SELECT COUNT(*) FROM project_members WHERE project_id = ? AND user_id = ? AND left_at IS NULL`, projectID, userID).Scan(&n)
	ref.Member = n > 0
	return ref, nil
}

// projectCapabilities 汇总当前账号在项目内的能力，供前端展示按钮；后端每个操作仍单独校验。
func projectCapabilities(z *authz, ref projectRef) map[string]bool {
	out := map[string]bool{}
	for _, code := range []string{"project.view", "project.edit", "project.members.manage", "project.progress.adjust", "project.close", "project.archive", "project.reopen", "work.view", "work.create"} {
		out[code] = z.canProject(code, ref)
	}
	// 需要全部工作项范围的能力：分配给他人、例外改期。
	out["work.assign.others"] = z.workScopeAll("work.assign", ref)
	out["work.deadline.override"] = z.workScopeAll("work.deadline.override", ref)
	return out
}

// approverEligible 判断候选人能否审批申请人的工作项：账号有效、不是申请人、具备审批能力且能访问该项目和工作项。
func (a *App) approverEligible(ctx context.Context, q queryer, projectID, candidateID, applicantID, perm string) bool {
	if _, tx := q.(*sql.Tx); !tx {
		ctx = a.withCollabAccountSnapshot(ctx)
	}
	if candidateID == "" || candidateID == applicantID || !a.userActive(ctx, candidateID) {
		return false
	}
	z, err := a.loadAuthzQT(ctx, q, candidateID)
	if err != nil {
		return false
	}
	ref, err := a.projectRefFor(ctx, q, projectID, candidateID)
	if err != nil {
		return false
	}
	g, err := loadRelationGraph(ctx, q)
	if err != nil {
		return false
	}
	w := workRef{Project: ref, AssigneeID: applicantID, Subordinate: g.subordinates(projectID, candidateID)[applicantID]}
	return z.canWork(perm, w)
}

// resolveApprover 按“项目内上级 → 全局直属上级 → 项目负责人 → 兜底审批人”解析审批人；均不可用时返回空（待配置）。
func (a *App) resolveApprover(ctx context.Context, q queryer, projectID, assigneeID string) (string, error) {
	p, err := loadProject(ctx, q, projectID)
	if err != nil {
		return "", err
	}
	g, err := loadRelationGraph(ctx, q)
	if err != nil {
		return "", err
	}
	candidates := []string{g.project[projectID][assigneeID], g.global[assigneeID], p.OwnerID, p.FallbackApproverID}
	for _, c := range candidates {
		if c != "" && (a.approverEligible(ctx, q, projectID, c, assigneeID, "work.deadline.approve") || a.approverEligible(ctx, q, projectID, c, assigneeID, "work.accept")) {
			return c, nil
		}
	}
	return "", nil
}

// visibleWorkStats 统计当前账号可见范围内的工作项数量，避免以统计泄漏受限数据。
func (a *App) visibleWorkStats(ctx context.Context, z *authz, ref projectRef, g *relationGraph, now time.Time) (int, int, int, error) {
	rows, err := a.collab.db.QueryContext(ctx, `SELECT w.id, w.assignee_id, w.status, w.deadline_at, EXISTS(SELECT 1 FROM work_collaborators c WHERE c.work_id = w.id AND c.user_id = ?) FROM work_items w WHERE w.project_id = ?`, z.UserID, ref.ID)
	if err != nil {
		return 0, 0, 0, err
	}
	defer rows.Close()
	subs := g.subordinates(ref.ID, z.UserID)
	total, open, overdue := 0, 0, 0
	for rows.Next() {
		var id, assignee, status string
		var deadline int64
		var collab bool
		if err = rows.Scan(&id, &assignee, &status, &deadline, &collab); err != nil {
			return 0, 0, 0, err
		}
		if !z.canWork("work.view", workRef{Project: ref, AssigneeID: assignee, Collaborator: collab, Subordinate: subs[assignee]}) {
			continue
		}
		total++
		if status != "done" && status != "cancelled" {
			open++
			if now.After(fromMS(deadline)) {
				overdue++
			}
		}
	}
	return total, open, overdue, rows.Err()
}

func (a *App) listProjects(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "project.view")
	if !ok {
		return
	}
	z, _ := a.authzFor(r, u.ID)
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT `+projectColumns+` FROM projects ORDER BY archived_at IS NOT NULL, end_date, code`)
	if err != nil {
		failErr(w, err)
		return
	}
	all := []Project{}
	for rows.Next() {
		p, err := scanProject(rows)
		if err != nil {
			rows.Close()
			failErr(w, err)
			return
		}
		all = append(all, p)
	}
	rows.Close()
	g, err := loadRelationGraph(r.Context(), a.collab.db)
	if err != nil {
		failErr(w, err)
		return
	}
	search := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	status := r.URL.Query().Get("status")
	now := a.now()
	out := []Project{}
	for _, p := range all {
		ref := projectRef{ID: p.ID, OwnerID: p.OwnerID, Member: g.members[p.ID][u.ID]}
		if !z.canProject("project.view", ref) {
			continue
		}
		if search != "" && !strings.Contains(strings.ToLower(p.Code+" "+p.Name), search) {
			continue
		}
		if status == "archived" && p.ArchivedAt == nil || status != "" && status != "archived" && (p.Status != status || p.ArchivedAt != nil) {
			continue
		}
		p.VisibleWork, p.VisibleOpen, p.VisibleOverdue, _ = a.visibleWorkStats(r.Context(), z, ref, g, now)
		p.Capabilities = projectCapabilities(z, ref)
		p.OwnerName = a.collabDisplayName(r.Context(), p.OwnerID)
		p.FallbackApproverName = a.collabDisplayName(r.Context(), p.FallbackApproverID)
		out = append(out, p)
	}
	page, size := pageParams(r)
	writeJSON(w, 200, paginate(out, page, size))
}

// projectFor 读取项目并校验能力；无查看权限时统一返回不存在，防止枚举。
func (a *App) projectFor(r *http.Request, u User, id, perm string) (Project, projectRef, *authz, error) {
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		return Project{}, projectRef{}, nil, err
	}
	p, err := loadProject(r.Context(), a.collab.db, id)
	if err != nil {
		return p, projectRef{}, z, err
	}
	ref, err := a.projectRefFor(r.Context(), a.collab.db, id, u.ID)
	if err != nil {
		return p, ref, z, err
	}
	if !z.canProject("project.view", ref) {
		return p, ref, z, errNotFound
	}
	if perm != "" && !z.canProject(perm, ref) {
		return p, ref, z, httpError(403, "当前账号没有此操作权限")
	}
	return p, ref, z, nil
}

func (a *App) getProject(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "project.view")
	if !ok {
		return
	}
	p, ref, z, err := a.projectFor(r, u, r.PathValue("id"), "")
	if err != nil {
		failErr(w, err)
		return
	}
	g, _ := loadRelationGraph(r.Context(), a.collab.db)
	p.VisibleWork, p.VisibleOpen, p.VisibleOverdue, _ = a.visibleWorkStats(r.Context(), z, ref, g, a.now())
	p.Capabilities = projectCapabilities(z, ref)
	p.OwnerName = a.collabDisplayName(r.Context(), p.OwnerID)
	p.FallbackApproverName = a.collabDisplayName(r.Context(), p.FallbackApproverID)
	resp := map[string]any{"project": p}
	if approver, _ := a.resolveApprover(r.Context(), a.collab.db, p.ID, p.OwnerID); approver == "" {
		resp["approvalWarning"] = "项目负责人的工作没有可用的独立审批人，请配置兜底审批人；在此之前负责人本人的改期与验收提交将被禁用"
	}
	writeJSON(w, 200, resp)
}

func validDate(s string) bool {
	_, err := time.Parse("2006-01-02", s)
	return err == nil
}

// createProject 在同一事务内创建项目及负责人、创建人成员关系，并校验双方都能访问新项目。
func (a *App) createProject(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "project.create")
	if !ok {
		return
	}
	var in struct {
		Code               string          `json:"code"`               // 项目编码，大写字母开头 2–12 位
		Name               string          `json:"name"`               // 名称
		Description        string          `json:"description"`        // 简介
		OwnerID            string          `json:"ownerId"`            // 负责人
		FallbackApproverID string          `json:"fallbackApproverId"` // 兜底审批人
		StartDate          string          `json:"startDate"`          // 开始日期
		EndDate            string          `json:"endDate"`            // 结束日期
		Timezone           string          `json:"timezone"`           // 时区
		InitialBp          int             `json:"initialBp"`          // 初始进度 bp
		Status             string          `json:"status"`             // not_started 或 in_progress
		AcceptanceEnabled  bool            `json:"acceptanceEnabled"`  // 新工作项默认验收
		ReminderPolicy     *ReminderPolicy `json:"reminderPolicy"`     // 提醒规则，空值使用默认
	}
	if !decode(w, r, &in) {
		return
	}
	in.Code, in.Name, in.Description = strings.ToUpper(strings.TrimSpace(in.Code)), strings.TrimSpace(in.Name), strings.TrimSpace(in.Description)
	if in.Timezone == "" {
		in.Timezone = "Asia/Shanghai"
	}
	if in.Status == "" {
		in.Status = "not_started"
	}
	policy := defaultReminderPolicy()
	if in.ReminderPolicy != nil {
		policy = *in.ReminderPolicy
		policy.Version = 1
	}
	if _, err := time.LoadLocation(in.Timezone); err != nil {
		fail(w, 400, "时区无效")
		return
	}
	switch {
	case !projectCodePattern.MatchString(in.Code):
		fail(w, 400, "项目编码需大写字母开头的 2–12 位大写字母或数字")
	case in.Name == "" || utf8.RuneCountInString(in.Name) > 100:
		fail(w, 400, "项目名称必填，最多 100 字")
	case utf8.RuneCountInString(in.Description) > 2000:
		fail(w, 400, "项目简介最多 2000 字")
	case in.OwnerID == "":
		fail(w, 400, "请选择项目负责人")
	case !validDate(in.EndDate) || (in.StartDate != "" && !validDate(in.StartDate)):
		fail(w, 400, "日期格式应为 YYYY-MM-DD，结束日期必填")
	case in.StartDate != "" && in.StartDate > in.EndDate:
		fail(w, 400, "开始日期不能晚于结束日期")
	case in.InitialBp < 0 || in.InitialBp > 10000:
		fail(w, 400, "初始进度需在 0.00% 至 100.00% 之间")
	case in.Status != "not_started" && in.Status != "in_progress":
		fail(w, 400, "新建项目只能选择未开始或进行中")
	case !policy.valid():
		fail(w, 400, "提醒规则无效")
	default:
		goto valid
	}
	return
valid:
	if !a.checkProjectUsers(w, r, u, in.OwnerID, in.FallbackApproverID) {
		return
	}
	if !a.userActive(r.Context(), in.OwnerID) {
		fail(w, 400, "负责人不是有效账号")
		return
	}
	if in.FallbackApproverID != "" && !a.userActive(r.Context(), in.FallbackApproverID) {
		fail(w, 400, "兜底审批人不是有效账号")
		return
	}
	now := a.now()
	id := newID()
	status := in.Status
	if in.InitialBp >= 10000 {
		status = "pending_close"
	}
	policyJSON, _ := json.Marshal(policy)
	var warning string
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		var n int
		_ = tx.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM projects WHERE code = ?`, in.Code).Scan(&n)
		if n > 0 {
			return httpError(409, "项目编码已存在")
		}
		if _, e := tx.ExecContext(r.Context(), `INSERT INTO projects(id, code, name, description, owner_id, owner_name, fallback_approver_id, start_date, end_date, timezone, initial_bp, current_bp, status, acceptance_enabled, reminder_policy, created_at, updated_at, created_by, created_by_name)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, in.Code, in.Name, in.Description, in.OwnerID, a.collabDisplayName(r.Context(), in.OwnerID), nullString(in.FallbackApproverID), nullString(in.StartDate), in.EndDate, in.Timezone,
			in.InitialBp, in.InitialBp, status, in.AcceptanceEnabled, string(policyJSON), ms(now), ms(now), u.ID, userDisplay(u)); e != nil {
			return e
		}
		members := []struct{ id, kind string }{{in.OwnerID, "owner"}}
		if u.ID != in.OwnerID {
			members = append(members, struct{ id, kind string }{u.ID, "developer"})
		}
		if in.FallbackApproverID != "" && in.FallbackApproverID != in.OwnerID && in.FallbackApproverID != u.ID {
			members = append(members, struct{ id, kind string }{in.FallbackApproverID, "observer"})
		}
		for _, m := range members {
			if _, e := tx.ExecContext(r.Context(), `INSERT INTO project_members(project_id, user_id, member_kind, display_name, joined_at) VALUES(?,?,?,?,?)`, id, m.id, m.kind, a.collabDisplayName(r.Context(), m.id), ms(now)); e != nil {
				return e
			}
		}
		// 创建人必须能访问新项目；指定的负责人必须具备项目管理能力，不能创建出负责人无权查看的项目。
		creator, e := a.loadAuthzQT(r.Context(), tx, u.ID)
		if e != nil {
			return e
		}
		creatorRef, _ := a.projectRefFor(r.Context(), tx, id, u.ID)
		if !creator.canProject("project.view", creatorRef) {
			return httpError(403, "您的数据授权无法访问新建项目，请联系管理员调整授权后再创建")
		}
		owner, e := a.loadAuthzQT(r.Context(), tx, in.OwnerID)
		if e != nil {
			return e
		}
		ownerRef, _ := a.projectRefFor(r.Context(), tx, id, in.OwnerID)
		if !owner.canProject("project.view", ownerRef) || !owner.canProject("project.edit", ownerRef) || !owner.canProject("project.members.manage", ownerRef) {
			return httpError(400, "所选负责人没有项目管理能力或无法访问该项目，请先为其分配项目负责人角色")
		}
		if approver, e := a.resolveApprover(r.Context(), tx, id, in.OwnerID); e != nil {
			return e
		} else if approver == "" {
			warning = "负责人的工作暂无独立审批人，请配置兜底审批人或汇报关系；在此之前负责人本人的改期与验收提交将被禁用"
		}
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "project.create", ResourceKind: "project", ResourceID: id, ProjectID: id, After: map[string]any{"code": in.Code, "name": in.Name, "ownerId": in.OwnerID, "initialBp": in.InitialBp}, RequestID: requestID(r)}); e != nil {
			return e
		}
		return bumpAuthzEpoch(r.Context(), tx)
	})
	if err != nil {
		failErr(w, err)
		return
	}
	p, _ := loadProject(r.Context(), a.collab.db, id)
	writeJSON(w, 201, map[string]any{"project": p, "approvalWarning": warning})
}

// ensureProjectWritable 归档项目拒绝全部普通写入；已结项项目拒绝工作项与进度变更。
func ensureProjectWritable(p Project) error {
	if p.ArchivedAt != nil {
		return httpError(409, "项目已归档，只读")
	}
	if p.Status == "closed" {
		return httpError(409, "项目已结项，请先重新打开")
	}
	return nil
}

// patchProject 白名单编辑；不接受直接修改当前进度、初始进度或编码。
func (a *App) patchProject(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "project.edit")
	if !ok {
		return
	}
	var in struct {
		ExpectedVersion    int64           `json:"expectedVersion"`    // 乐观锁版本
		Name               *string         `json:"name"`               // 名称
		Description        *string         `json:"description"`        // 简介
		StartDate          *string         `json:"startDate"`          // 开始日期
		EndDate            *string         `json:"endDate"`            // 结束日期
		Status             *string         `json:"status"`             // 仅允许未开始、进行中、暂停之间切换
		AcceptanceEnabled  *bool           `json:"acceptanceEnabled"`  // 新工作项默认验收，不影响已有工作项
		FallbackApproverID *string         `json:"fallbackApproverId"` // 兜底审批人
		OwnerID            *string         `json:"ownerId"`            // 负责人移交，需要成员管理权限
		ReminderPolicy     *ReminderPolicy `json:"reminderPolicy"`     // 提醒规则
	}
	if !decode(w, r, &in) {
		return
	}
	id := r.PathValue("id")
	p, ref, z, err := a.projectFor(r, u, id, "project.edit")
	if err != nil {
		failErr(w, err)
		return
	}
	if err = ensureProjectWritable(p); err != nil {
		failErr(w, err)
		return
	}
	next := p
	if in.Name != nil {
		next.Name = strings.TrimSpace(*in.Name)
	}
	if in.Description != nil {
		next.Description = strings.TrimSpace(*in.Description)
	}
	if in.StartDate != nil {
		next.StartDate = *in.StartDate
	}
	if in.EndDate != nil {
		next.EndDate = *in.EndDate
	}
	if in.AcceptanceEnabled != nil {
		next.AcceptanceEnabled = *in.AcceptanceEnabled
	}
	if in.FallbackApproverID != nil {
		next.FallbackApproverID = *in.FallbackApproverID
	}
	if in.ReminderPolicy != nil {
		next.ReminderPolicy = *in.ReminderPolicy
		next.ReminderPolicy.Version = p.ReminderPolicy.Version + 1
	}
	if in.Status != nil {
		allowed := map[string]bool{"not_started": true, "in_progress": true, "paused": true}
		if !allowed[*in.Status] || !allowed[p.Status] {
			fail(w, 400, "此处只能在未开始、进行中、暂停之间切换；待结项与结项由进度和结项流程控制")
			return
		}
		next.Status = *in.Status
	}
	if !a.checkProjectUsers(w, r, u, next.FallbackApproverID) {
		return
	}
	if in.OwnerID != nil && !a.checkProjectUsers(w, r, u, *in.OwnerID) {
		return
	}
	ownerChanged := in.OwnerID != nil && *in.OwnerID != p.OwnerID
	if ownerChanged {
		if !z.canProject("project.members.manage", ref) {
			fail(w, 403, "移交负责人需要项目成员管理权限")
			return
		}
		next.OwnerID = *in.OwnerID
		if !a.userActive(r.Context(), next.OwnerID) {
			fail(w, 400, "新负责人不是有效账号")
			return
		}
	}
	if next.Name == "" || utf8.RuneCountInString(next.Name) > 100 || utf8.RuneCountInString(next.Description) > 2000 || !validDate(next.EndDate) ||
		(next.StartDate != "" && (!validDate(next.StartDate) || next.StartDate > next.EndDate)) || !next.ReminderPolicy.valid() {
		fail(w, 400, "项目字段无效：名称必填，日期格式 YYYY-MM-DD 且开始不晚于结束，提醒规则需有效")
		return
	}
	if next.FallbackApproverID != "" && !a.userActive(r.Context(), next.FallbackApproverID) {
		fail(w, 400, "兜底审批人不是有效账号")
		return
	}
	now := a.now()
	policyJSON, _ := json.Marshal(next.ReminderPolicy)
	affected := 0
	err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		res, e := tx.ExecContext(r.Context(), `UPDATE projects SET name = ?, description = ?, start_date = ?, end_date = ?, status = ?, acceptance_enabled = ?, fallback_approver_id = ?, owner_id = ?, owner_name = ?, reminder_policy = ?, updated_at = ?, version = version + 1
			WHERE id = ? AND version = ?`, next.Name, next.Description, nullString(next.StartDate), next.EndDate, next.Status, next.AcceptanceEnabled, nullString(next.FallbackApproverID), next.OwnerID, a.collabDisplayName(r.Context(), next.OwnerID), string(policyJSON), ms(now), id, in.ExpectedVersion)
		if e != nil {
			return e
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return httpError(409, "项目已被他人修改，请刷新后重试")
		}
		if ownerChanged {
			if _, e = tx.ExecContext(r.Context(), `INSERT INTO project_members(project_id, user_id, member_kind, display_name, joined_at) VALUES(?,?,?,?,?)
				ON CONFLICT(project_id, user_id) DO UPDATE SET member_kind = 'owner', left_at = NULL`, id, next.OwnerID, "owner", a.collabDisplayName(r.Context(), next.OwnerID), ms(now)); e != nil {
				return e
			}
			if _, e = tx.ExecContext(r.Context(), `UPDATE project_members SET member_kind = 'developer' WHERE project_id = ? AND user_id = ? AND member_kind = 'owner'`, id, p.OwnerID); e != nil {
				return e
			}
			owner, e := a.loadAuthzQT(r.Context(), tx, next.OwnerID)
			if e != nil {
				return e
			}
			ownerRef, _ := a.projectRefFor(r.Context(), tx, id, next.OwnerID)
			if !owner.canProject("project.edit", ownerRef) || !owner.canProject("project.members.manage", ownerRef) {
				return httpError(400, "新负责人没有项目管理能力，请先为其分配角色")
			}
			if e = bumpAuthzEpoch(r.Context(), tx); e != nil {
				return e
			}
		}
		// 修改计划结束日期不批量改动工作项截止时间，仅统计受影响工作项供展示。
		if next.EndDate != p.EndDate {
			if end, e := projectEndInstant(next); e == nil {
				_ = tx.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM work_items WHERE project_id = ? AND status NOT IN ('done','cancelled') AND deadline_at > ?`, id, ms(end)).Scan(&affected)
			}
		}
		if in.ReminderPolicy != nil && next.ReminderPolicy != p.ReminderPolicy {
			if e = a.rebuildProjectReminders(r.Context(), tx, id, now); e != nil {
				return e
			}
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "project.update", ResourceKind: "project", ResourceID: id, ProjectID: id,
			Before: projectAuditView(p), After: projectAuditView(next), RequestID: requestID(r)})
	})
	if err != nil {
		failErr(w, err)
		return
	}
	updated, _ := loadProject(r.Context(), a.collab.db, id)
	writeJSON(w, 200, map[string]any{"project": updated, "deadlineAfterEnd": affected})
}

func projectAuditView(p Project) map[string]any {
	return map[string]any{"name": p.Name, "startDate": p.StartDate, "endDate": p.EndDate, "status": p.Status, "ownerId": p.OwnerID, "fallbackApproverId": p.FallbackApproverID, "acceptanceEnabled": p.AcceptanceEnabled, "reminderPolicy": p.ReminderPolicy}
}

// projectEndInstant 返回项目结束日期在项目时区当天结束的绝对时间。
func projectEndInstant(p Project) (time.Time, error) {
	loc, err := time.LoadLocation(p.Timezone)
	if err != nil {
		return time.Time{}, err
	}
	d, err := time.ParseInLocation("2006-01-02", p.EndDate, loc)
	if err != nil {
		return time.Time{}, err
	}
	return d.Add(24*time.Hour - time.Minute), nil
}

// ProjectMember 是项目成员及有效汇报链展示。
type ProjectMember struct {
	UserID           string     `json:"userId"`           // 成员
	Name             string     `json:"name"`             // 姓名
	MemberKind       string     `json:"memberKind"`       // owner、developer、observer
	ManagerID        string     `json:"managerId"`        // 项目内上级
	EffectiveManager string     `json:"effectiveManager"` // 有效上级（项目内优先，否则全局）
	EffectiveName    string     `json:"effectiveName"`    // 有效上级姓名
	Approver         string     `json:"approver"`         // 按规则解析出的审批人，空值表示待配置
	ApproverName     string     `json:"approverName"`     // 审批人姓名
	JoinedAt         time.Time  `json:"joinedAt"`         // 加入时间
	LeftAt           *time.Time `json:"leftAt,omitempty"` // 退出时间
	Active           bool       `json:"active"`           // 账号是否有效
}

func (a *App) projectMembers(ctx context.Context, q queryer, projectID string, withApprovers bool) ([]ProjectMember, error) {
	rows, err := q.QueryContext(ctx, `SELECT user_id, member_kind, COALESCE(manager_id,''), display_name, joined_at, left_at FROM project_members WHERE project_id = ? ORDER BY left_at IS NOT NULL, CASE member_kind WHEN 'owner' THEN 0 WHEN 'developer' THEN 1 ELSE 2 END, joined_at`, projectID)
	if err != nil {
		return nil, err
	}
	out := []ProjectMember{}
	for rows.Next() {
		var m ProjectMember
		var joined int64
		var left sql.NullInt64
		if err = rows.Scan(&m.UserID, &m.MemberKind, &m.ManagerID, &m.Name, &joined, &left); err != nil {
			rows.Close()
			return nil, err
		}
		m.JoinedAt, m.LeftAt = fromMS(joined), timePtr(left)
		out = append(out, m)
	}
	rows.Close()
	g, err := loadRelationGraph(ctx, q)
	if err != nil {
		return nil, err
	}
	for i := range out {
		m := &out[i]
		if n := a.collabDisplayName(ctx, m.UserID); n != "已删除账号" {
			m.Name = n
		}
		m.Active = a.userActive(ctx, m.UserID)
		m.EffectiveManager = g.manager(projectID, m.UserID)
		m.EffectiveName = a.collabDisplayName(ctx, m.EffectiveManager)
		if withApprovers && m.LeftAt == nil {
			m.Approver, _ = a.resolveApprover(ctx, q, projectID, m.UserID)
			m.ApproverName = a.collabDisplayName(ctx, m.Approver)
		}
	}
	return out, nil
}

func (a *App) getProjectMembers(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "project.view")
	if !ok {
		return
	}
	p, _, _, err := a.projectFor(r, u, r.PathValue("id"), "")
	if err != nil {
		failErr(w, err)
		return
	}
	members, err := a.projectMembers(r.Context(), a.collab.db, p.ID, true)
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]any{"members": members, "version": p.Version})
}

// saveProjectMembers 整体保存成员与项目内上级；退出成员前须先移交其未完成工作与待办审批。
func (a *App) saveProjectMembers(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "project.members.manage")
	if !ok {
		return
	}
	var in struct {
		ExpectedVersion int64 `json:"expectedVersion"` // 项目乐观锁版本
		Members         []struct {
			UserID     string `json:"userId"`     // 成员
			MemberKind string `json:"memberKind"` // developer、observer；负责人由项目负责人字段决定
			ManagerID  string `json:"managerId"`  // 项目内上级，可空
		} `json:"members"`
	}
	if !decode(w, r, &in) {
		return
	}
	id := r.PathValue("id")
	p, _, _, err := a.projectFor(r, u, id, "project.members.manage")
	if err != nil {
		failErr(w, err)
		return
	}
	if p.ArchivedAt != nil {
		fail(w, 409, "项目已归档，只读")
		return
	}
	ids := []string{}
	for _, m := range in.Members {
		ids = append(ids, m.UserID, m.ManagerID)
	}
	if !a.checkProjectUsers(w, r, u, ids...) {
		return
	}
	wanted := map[string]string{}
	managers := map[string]string{}
	for _, m := range in.Members {
		if m.UserID == "" || wanted[m.UserID] != "" {
			fail(w, 400, "成员重复或为空")
			return
		}
		kind := m.MemberKind
		if m.UserID == p.OwnerID {
			kind = "owner"
		} else if kind != "developer" && kind != "observer" {
			fail(w, 400, "成员身份无效")
			return
		}
		wanted[m.UserID] = kind
		if m.ManagerID != "" {
			managers[m.UserID] = m.ManagerID
		}
	}
	if wanted[p.OwnerID] == "" {
		fail(w, 400, "项目负责人必须保留为成员；如需更换请先移交负责人")
		return
	}
	for uid, mgr := range managers {
		if mgr == uid || wanted[mgr] == "" {
			fail(w, 400, "项目内上级必须是本项目的其他成员")
			return
		}
	}
	now := a.now()
	err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		res, e := tx.ExecContext(r.Context(), `UPDATE projects SET version = version + 1, updated_at = ? WHERE id = ? AND version = ?`, ms(now), id, in.ExpectedVersion)
		if e != nil {
			return e
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return httpError(409, "项目已被他人修改，请刷新后重试")
		}
		current, e := a.projectMembers(r.Context(), tx, id, false)
		if e != nil {
			return e
		}
		active := map[string]ProjectMember{}
		for _, m := range current {
			if m.LeftAt == nil {
				active[m.UserID] = m
			}
		}
		for uid := range active {
			if wanted[uid] != "" {
				continue
			}
			// 成员退出：校验其在本项目内没有未完成工作与待办审批。
			var n int
			_ = tx.QueryRowContext(r.Context(), `SELECT
				(SELECT COUNT(*) FROM work_items WHERE project_id = ? AND (assignee_id = ? OR approver_id = ?) AND status NOT IN ('done','cancelled')) +
				(SELECT COUNT(*) FROM deadline_requests d JOIN work_items wi ON wi.id = d.work_id WHERE wi.project_id = ? AND d.approver_id = ? AND d.status = 'pending') +
				(SELECT COUNT(*) FROM work_acceptances c JOIN work_items wi ON wi.id = c.work_id WHERE wi.project_id = ? AND c.approver_id = ? AND c.status = 'pending')`,
				id, uid, uid, id, uid, id, uid).Scan(&n)
			if n > 0 || uid == p.FallbackApproverID {
				return httpError(409, "成员「"+a.collabDisplayName(r.Context(), uid)+"」仍有未完成工作、审批职责或为兜底审批人，请先移交")
			}
			if _, e = tx.ExecContext(r.Context(), `UPDATE project_members SET left_at = ?, manager_id = NULL WHERE project_id = ? AND user_id = ?`, ms(now), id, uid); e != nil {
				return e
			}
			if _, e = tx.ExecContext(r.Context(), `UPDATE project_members SET manager_id = NULL WHERE project_id = ? AND manager_id = ?`, id, uid); e != nil {
				return e
			}
		}
		for uid, kind := range wanted {
			if _, isActive := active[uid]; !isActive && !a.userActive(r.Context(), uid) {
				return httpError(400, "新增成员不是有效账号")
			}
			if _, e = tx.ExecContext(r.Context(), `INSERT INTO project_members(project_id, user_id, member_kind, manager_id, display_name, joined_at) VALUES(?,?,?,?,?,?)
				ON CONFLICT(project_id, user_id) DO UPDATE SET member_kind = excluded.member_kind, manager_id = excluded.manager_id, display_name = excluded.display_name,
				joined_at = CASE WHEN project_members.left_at IS NULL THEN project_members.joined_at ELSE excluded.joined_at END, left_at = NULL`,
				id, uid, kind, nullString(managers[uid]), a.collabDisplayName(r.Context(), uid), ms(now)); e != nil {
				return e
			}
		}
		g, e := loadRelationGraph(r.Context(), tx)
		if e != nil {
			return e
		}
		if e = g.validate(); e != nil {
			return e
		}
		before := []string{}
		for uid := range active {
			before = append(before, uid)
		}
		sort.Strings(before)
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "project.members", ResourceKind: "project", ResourceID: id, ProjectID: id, Before: before, After: in.Members, RequestID: requestID(r)}); e != nil {
			return e
		}
		return bumpAuthzEpoch(r.Context(), tx)
	})
	if err != nil {
		failErr(w, err)
		return
	}
	members, _ := a.projectMembers(r.Context(), a.collab.db, id, true)
	updated, _ := loadProject(r.Context(), a.collab.db, id)
	writeJSON(w, 200, map[string]any{"members": members, "version": updated.Version})
}

// HandoverItem 是需要显式移交的待办。
type HandoverItem struct {
	Kind          string `json:"kind"`          // work 工作项审批人、deadline 改期申请、acceptance 验收
	ID            string `json:"id"`            // 目标编号
	WorkID        string `json:"workId"`        // 工作项
	WorkNumber    string `json:"workNumber"`    // 工作项编号
	Title         string `json:"title"`         // 工作项标题
	ApproverID    string `json:"approverId"`    // 当前审批人（可能为空）
	ApproverName  string `json:"approverName"`  // 当前审批人姓名
	Reason        string `json:"reason"`        // 需要移交的原因
	Suggested     string `json:"suggested"`     // 按当前规则解析出的建议审批人
	SuggestedName string `json:"suggestedName"` // 建议审批人姓名
}

// projectHandovers 列出审批人缺失或失效的工作项、改期申请与验收，供负责人批量移交。
func (a *App) projectHandovers(ctx context.Context, q queryer, p Project) ([]HandoverItem, error) {
	out := []HandoverItem{}
	type row struct {
		kind, id, workID, title, approver, assignee, applicant string
		number                                                 int
	}
	rows, err := q.QueryContext(ctx, `SELECT 'work', id, id, title, COALESCE(approver_id,''), assignee_id, assignee_id, number FROM work_items WHERE project_id = ? AND status NOT IN ('done','cancelled')
		UNION ALL SELECT 'deadline', d.id, w.id, w.title, COALESCE(d.approver_id,''), w.assignee_id, d.requester_id, w.number FROM deadline_requests d JOIN work_items w ON w.id = d.work_id WHERE w.project_id = ? AND d.status = 'pending'
		UNION ALL SELECT 'acceptance', c.id, w.id, w.title, c.approver_id, w.assignee_id, c.submitter_id, w.number FROM work_acceptances c JOIN work_items w ON w.id = c.work_id WHERE w.project_id = ? AND c.status = 'pending'`, p.ID, p.ID, p.ID)
	if err != nil {
		return nil, err
	}
	list := []row{}
	for rows.Next() {
		var x row
		_ = rows.Scan(&x.kind, &x.id, &x.workID, &x.title, &x.approver, &x.assignee, &x.applicant, &x.number)
		list = append(list, x)
	}
	rows.Close()
	for _, x := range list {
		perm := "work.deadline.approve"
		if x.kind == "acceptance" {
			perm = "work.accept"
		}
		reason := ""
		if x.approver == "" {
			reason = "未配置可用审批人"
		} else if !a.approverEligible(ctx, q, p.ID, x.approver, x.applicant, perm) {
			if x.kind == "work" && a.approverEligible(ctx, q, p.ID, x.approver, x.applicant, "work.accept") {
				continue
			}
			reason = "审批人已失效或失去审批资格"
		}
		if reason == "" {
			continue
		}
		suggested, _ := a.resolveApprover(ctx, q, p.ID, x.applicant)
		out = append(out, HandoverItem{Kind: x.kind, ID: x.id, WorkID: x.workID, WorkNumber: workNumber(p.Code, x.number), Title: x.title, ApproverID: x.approver, ApproverName: a.collabDisplayName(ctx, x.approver), Reason: reason, Suggested: suggested, SuggestedName: a.collabDisplayName(ctx, suggested)})
	}
	return out, nil
}

func (a *App) getProjectHandovers(w http.ResponseWriter, r *http.Request) {
	r = r.WithContext(a.withCollabAccountSnapshot(r.Context()))
	u, ok := a.require(w, r, "project.members.manage")
	if !ok {
		return
	}
	p, _, _, err := a.projectFor(r, u, r.PathValue("id"), "project.members.manage")
	if err != nil {
		failErr(w, err)
		return
	}
	items, err := a.projectHandovers(r.Context(), a.collab.db, p)
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, items)
}

// requestProjectUsers 云端普通账号只能选择当前请求工作区成员；超级管理员保留实例管理能力。
func (a *App) requestProjectUsers(r *http.Request, u User) (map[string]bool, error) {
	if !isCloudMode() {
		return nil, nil
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		return nil, err
	}
	if z.Super {
		return nil, nil
	}
	ws, _, err := a.resolveRequestWorkspace(r, u)
	if err != nil {
		return nil, err
	}
	allowed := map[string]bool{}
	a.workspaces.mu.Lock()
	defer a.workspaces.mu.Unlock()
	for _, m := range a.workspaces.data.Members {
		if m.WorkspaceID == ws.ID {
			allowed[m.UserID] = true
		}
	}
	return allowed, nil
}

// checkProjectUsers 在进入协作事务之前验证全部目标，错误不暴露目标账号是否存在。
func (a *App) checkProjectUsers(w http.ResponseWriter, r *http.Request, u User, ids ...string) bool {
	allowed, err := a.requestProjectUsers(r, u)
	if err != nil {
		failErr(w, err)
		return false
	}
	for _, id := range ids {
		if id != "" && allowed != nil && !allowed[id] {
			fail(w, 403, "只能选择当前工作区成员")
			return false
		}
	}
	return true
}
