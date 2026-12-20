// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

const maxBp = 10000

var percentPattern = regexp.MustCompile(`^\d{1,3}(\.\d{1,2})?$`)

// parsePercentText 把最多两位小数的百分点文本严格转换为 bp，多余小数直接报错，不四舍五入。
func parsePercentText(s string) (int, error) {
	s = strings.TrimSpace(s)
	if !percentPattern.MatchString(s) {
		return 0, errors.New("请输入最多两位小数的百分点")
	}
	whole, frac, _ := strings.Cut(s, ".")
	for len(frac) < 2 {
		frac += "0"
	}
	var w, f int
	fmt.Sscanf(whole, "%d", &w)
	fmt.Sscanf(frac, "%d", &f)
	v := w*100 + f
	if v > maxBp {
		return 0, errors.New("不能超过 100.00 个百分点")
	}
	return v, nil
}

// formatBp 把 bp 格式化为两位小数百分比文本。
func formatBp(bp int) string {
	sign := ""
	if bp < 0 {
		sign, bp = "-", -bp
	}
	return fmt.Sprintf("%s%d.%02d%%", sign, bp/100, bp%100)
}

// ProgressEntry 是进度流水。
type ProgressEntry struct {
	ID         string    `json:"id"`                   // 流水编号
	ProjectID  string    `json:"projectId"`            // 项目
	WorkID     string    `json:"workId,omitempty"`     // 关联工作项
	WorkKey    string    `json:"workKey,omitempty"`    // 工作项编号
	WorkTitle  string    `json:"workTitle,omitempty"`  // 工作项标题
	Kind       string    `json:"kind"`                 // completion 完成贡献、reversal 冲回、adjustment 人工纠正
	DeltaBp    int       `json:"deltaBp"`              // 变更量
	BeforeBp   int       `json:"beforeBp"`             // 变更前
	AfterBp    int       `json:"afterBp"`              // 变更后
	Cycle      *int      `json:"cycle,omitempty"`      // 完成批次
	ReversesID string    `json:"reversesId,omitempty"` // 被冲回的流水
	Reversed   bool      `json:"reversed"`             // 本条是否已被冲回
	Reason     string    `json:"reason"`               // 原因或完成说明
	ActorID    string    `json:"actorId"`              // 操作人
	ActorName  string    `json:"actorName"`            // 操作人姓名快照
	CreatedAt  time.Time `json:"createdAt"`            // 发生时间
}

// progressChange 描述一次进度变更。
type progressChange struct {
	ProjectID, WorkID, Kind, ReversesID, Reason string
	Delta                                       int
	Cycle                                       int
	Actor                                       User
}

// applyProgressTx 是完成、验收、冲回和人工纠正共用的唯一事务入口：校验范围、写流水、更新项目进度与状态。
func applyProgressTx(ctx context.Context, tx *sql.Tx, now time.Time, c progressChange) (before, after int, statusChanged string, err error) {
	var status string
	var archived sql.NullInt64
	if err = tx.QueryRowContext(ctx, `SELECT current_bp, status, archived_at FROM projects WHERE id = ?`, c.ProjectID).Scan(&before, &status, &archived); err != nil {
		return
	}
	if archived.Valid {
		return before, before, "", httpError(409, "项目已归档，只读")
	}
	if status == "closed" {
		return before, before, "", httpError(409, "项目已结项，请先重新打开")
	}
	after = before + c.Delta
	if after > maxBp {
		return before, before, "", newProgressConflict(before)
	}
	if after < 0 {
		return before, before, "", httpError(409, "进度不能低于 0.00%")
	}
	var cycle any
	if c.Kind != "adjustment" {
		cycle = c.Cycle
	}
	if _, err = tx.ExecContext(ctx, `INSERT INTO progress_entries(id, project_id, work_id, kind, delta_bp, before_bp, after_bp, cycle, reverses_id, reason, actor_id, actor_name, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
		newID(), c.ProjectID, nullString(c.WorkID), c.Kind, c.Delta, before, after, cycle, nullString(c.ReversesID), c.Reason, c.Actor.ID, userDisplay(c.Actor), ms(now)); err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return before, before, "", httpError(409, "该完成批次已记录贡献或已被冲回，不能重复计入")
		}
		return
	}
	next := status
	if after >= maxBp && (status == "not_started" || status == "in_progress" || status == "paused") {
		next = "pending_close"
	} else if after < maxBp && status == "pending_close" {
		next = "in_progress"
	}
	if _, err = tx.ExecContext(ctx, `UPDATE projects SET current_bp = ?, status = ?, updated_at = ?, version = version + 1 WHERE id = ?`, after, next, ms(now), c.ProjectID); err != nil {
		return
	}
	if next != status {
		statusChanged = next
	}
	return before, after, statusChanged, nil
}

// progressConflict 是超过 100.00% 时返回的冲突，携带最新进度与剩余额度，不截断用户填写值。
type progressConflict struct {
	CurrentBp   int `json:"currentBp"`   // 最新进度
	RemainingBp int `json:"remainingBp"` // 剩余额度
}

func (e *progressConflict) Error() string {
	return fmt.Sprintf("贡献超过剩余额度：当前进度 %s，剩余 %s", formatBp(e.CurrentBp), formatBp(e.RemainingBp))
}

func newProgressConflict(current int) error {
	return &progressConflict{CurrentBp: current, RemainingBp: maxBp - current}
}

// failProgress 输出进度冲突详情，其余错误按通用规则处理。
func failProgress(w http.ResponseWriter, err error) {
	var pc *progressConflict
	if errors.As(err, &pc) {
		writeJSON(w, 409, map[string]any{"error": pc.Error(), "currentBp": pc.CurrentBp, "remainingBp": pc.RemainingBp})
		return
	}
	failErr(w, err)
}

// activeContributionTx 返回项目内尚未冲回的工作项贡献之和。
func activeContributionTx(ctx context.Context, q queryer, projectID string) (int, error) {
	var sum sql.NullInt64
	err := q.QueryRowContext(ctx, `SELECT SUM(e.delta_bp) FROM progress_entries e WHERE e.project_id = ? AND e.kind = 'completion'
		AND NOT EXISTS(SELECT 1 FROM progress_entries r WHERE r.reverses_id = e.id)`, projectID).Scan(&sum)
	return int(sum.Int64), err
}

// reverseCompletionTx 冲回工作项当前完成批次的贡献；零贡献也保留冲回流水。
func reverseCompletionTx(ctx context.Context, tx *sql.Tx, now time.Time, projectID, workID string, cycle int, reason string, actor User) (int, string, error) {
	var entryID string
	var delta int
	err := tx.QueryRowContext(ctx, `SELECT id, delta_bp FROM progress_entries WHERE work_id = ? AND cycle = ? AND kind = 'completion'`, workID, cycle).Scan(&entryID, &delta)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, "", httpError(409, "未找到该完成批次的贡献记录，无法冲回")
	}
	if err != nil {
		return 0, "", err
	}
	_, _, status, err := applyProgressTx(ctx, tx, now, progressChange{ProjectID: projectID, WorkID: workID, Kind: "reversal", ReversesID: entryID, Reason: reason, Delta: -delta, Cycle: cycle, Actor: actor})
	return delta, status, err
}

func (a *App) listProgressEntries(w http.ResponseWriter, r *http.Request) {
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
	subs := g.subordinates(p.ID, u.ID)
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT e.id, e.project_id, COALESCE(e.work_id,''), e.kind, e.delta_bp, e.before_bp, e.after_bp, e.cycle, COALESCE(e.reverses_id,''), e.reason, e.actor_id, e.actor_name, e.created_at,
		EXISTS(SELECT 1 FROM progress_entries x WHERE x.reverses_id = e.id), COALESCE(w.number,0), COALESCE(w.title,''), COALESCE(w.assignee_id,''),
		EXISTS(SELECT 1 FROM work_collaborators c WHERE c.work_id = e.work_id AND c.user_id = ?)
		FROM progress_entries e LEFT JOIN work_items w ON w.id = e.work_id WHERE e.project_id = ? ORDER BY e.created_at DESC, e.rowid DESC`, u.ID, p.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	defer rows.Close()
	out := []ProgressEntry{}
	for rows.Next() {
		var e ProgressEntry
		var cycle sql.NullInt64
		var at int64
		var number int
		var assignee string
		var collab bool
		if err = rows.Scan(&e.ID, &e.ProjectID, &e.WorkID, &e.Kind, &e.DeltaBp, &e.BeforeBp, &e.AfterBp, &cycle, &e.ReversesID, &e.Reason, &e.ActorID, &e.ActorName, &at, &e.Reversed, &number, &e.WorkTitle, &assignee, &collab); err != nil {
			failErr(w, err)
			return
		}
		if cycle.Valid {
			c := int(cycle.Int64)
			e.Cycle = &c
		}
		e.CreatedAt = fromMS(at)
		if e.WorkID != "" {
			e.WorkKey = workNumber(p.Code, number)
			// 无权查看的工作项只保留数值流水，隐藏标题与说明。
			if !z.canWork("work.view", workRef{Project: ref, AssigneeID: assignee, Collaborator: collab, Subordinate: subs[assignee]}) {
				e.WorkTitle, e.Reason = "（当前可见范围外的工作项）", ""
			}
		}
		out = append(out, e)
	}
	page, size := pageParams(r)
	writeJSON(w, 200, paginate(out, page, size))
}

// idempotency 处理 Idempotency-Key：同键同内容返回既有结果，同键不同内容返回 409。
type idempotency struct {
	Key, Operation, Hash, ActorID string
}

func requestIdempotency(r *http.Request, actorID, operation string, body any) (idempotency, error) {
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if key == "" {
		return idempotency{}, httpError(400, "该操作需要携带 Idempotency-Key 请求头")
	}
	if len(key) > 100 {
		return idempotency{}, httpError(400, "Idempotency-Key 过长")
	}
	raw, _ := json.Marshal(body)
	sum := sha256.Sum256(append([]byte(r.URL.Path+"\x00"), raw...))
	return idempotency{Key: key, Operation: operation, Hash: hex.EncodeToString(sum[:]), ActorID: actorID}, nil
}

// lookupTx 返回已提交的结果；不同内容复用同一键返回冲突。
func (i idempotency) lookupTx(ctx context.Context, q queryer, now time.Time) (string, bool, error) {
	var hash, result string
	var expires int64
	err := q.QueryRowContext(ctx, `SELECT request_hash, result_ref, expires_at FROM idempotency_records WHERE actor_id = ? AND operation = ? AND key = ?`, i.ActorID, i.Operation, i.Key).Scan(&hash, &result, &expires)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	if expires < ms(now) {
		return "", false, nil
	}
	if hash != i.Hash {
		return "", false, httpError(409, "Idempotency-Key 已用于不同内容的请求")
	}
	return result, true, nil
}

func (i idempotency) saveTx(ctx context.Context, tx *sql.Tx, now time.Time, result any) error {
	raw, _ := json.Marshal(result)
	_, err := tx.ExecContext(ctx, `INSERT INTO idempotency_records(actor_id, operation, key, request_hash, result_ref, expires_at) VALUES(?,?,?,?,?,?)
		ON CONFLICT(actor_id, operation, key) DO UPDATE SET request_hash = excluded.request_hash, result_ref = excluded.result_ref, expires_at = excluded.expires_at`,
		i.ActorID, i.Operation, i.Key, i.Hash, string(raw), ms(now.Add(7*24*time.Hour)))
	return err
}

// runIdempotent 在一个写事务中先查幂等记录，未命中再执行业务并保存结果。
func (a *App) runIdempotent(w http.ResponseWriter, r *http.Request, idem idempotency, fn func(tx *sql.Tx, now time.Time) (any, error)) {
	now := a.now()
	var replay string
	var result any
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		cached, found, e := idem.lookupTx(r.Context(), tx, now)
		if e != nil {
			return e
		}
		if found {
			replay = cached
			return nil
		}
		if result, e = fn(tx, now); e != nil {
			return e
		}
		return idem.saveTx(r.Context(), tx, now, result)
	})
	if err != nil {
		failProgress(w, err)
		return
	}
	if replay != "" {
		w.Header().Set("Idempotent-Replay", "true")
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(200)
		_, _ = w.Write([]byte(replay))
		return
	}
	a.wakeScheduler()
	writeJSON(w, 200, result)
}

// adjustProgress 按目标进度人工纠正：后端以当前值算差额，不得低于尚有效工作项贡献之和。
func (a *App) adjustProgress(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "project.progress.adjust")
	if !ok {
		return
	}
	var in struct {
		TargetBp        int    `json:"targetBp"`        // 目标进度 bp
		Reason          string `json:"reason"`          // 原因
		ExpectedVersion int64  `json:"expectedVersion"` // 项目版本
	}
	if !decode(w, r, &in) {
		return
	}
	in.Reason = strings.TrimSpace(in.Reason)
	if in.TargetBp < 0 || in.TargetBp > maxBp || in.Reason == "" || utf8.RuneCountInString(in.Reason) > 2000 {
		fail(w, 400, "目标进度需在 0.00% 至 100.00% 之间，原因必填且最多 2000 字")
		return
	}
	p, _, _, err := a.projectFor(r, u, r.PathValue("id"), "project.progress.adjust")
	if err != nil {
		failErr(w, err)
		return
	}
	idem, err := requestIdempotency(r, u.ID, "progress.adjust", in)
	if err != nil {
		failErr(w, err)
		return
	}
	a.runIdempotent(w, r, idem, func(tx *sql.Tx, now time.Time) (any, error) {
		var current int
		var version int64
		if e := tx.QueryRowContext(r.Context(), `SELECT current_bp, version FROM projects WHERE id = ?`, p.ID).Scan(&current, &version); e != nil {
			return nil, e
		}
		if version != in.ExpectedVersion {
			return nil, httpError(409, "项目已被他人修改，请刷新查看最新进度后重试")
		}
		if in.TargetBp == current {
			return nil, httpError(400, "目标进度与当前进度相同")
		}
		var initial int
		_ = tx.QueryRowContext(r.Context(), `SELECT initial_bp FROM projects WHERE id = ?`, p.ID).Scan(&initial)
		active, e := activeContributionTx(r.Context(), tx, p.ID)
		if e != nil {
			return nil, e
		}
		// 防止未来冲回出现负数：总进度不得低于全部尚有效工作项贡献之和。
		if in.TargetBp < active {
			return nil, httpError(409, fmt.Sprintf("目标进度不能低于尚有效的工作项贡献之和 %s，请先重新打开相关工作项", formatBp(active)))
		}
		before, after, status, e := applyProgressTx(r.Context(), tx, now, progressChange{ProjectID: p.ID, Kind: "adjustment", Delta: in.TargetBp - current, Reason: in.Reason, Actor: u})
		if e != nil {
			return nil, e
		}
		if e = writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "progress.adjust", ResourceKind: "project", ResourceID: p.ID, ProjectID: p.ID, Before: before, After: after, Reason: in.Reason, RequestID: requestID(r)}); e != nil {
			return nil, e
		}
		if e = a.emitEvent(r.Context(), tx, now, notifyEvent{Key: "progress.adjust:" + p.ID + ":" + newID(), Kind: "progress.adjusted", ProjectID: p.ID,
			Title: "项目进度人工纠正：" + p.Name, Summary: fmt.Sprintf("%s → %s，原因：%s", formatBp(before), formatBp(after), in.Reason), Recipients: []string{p.OwnerID}}); e != nil {
			return nil, e
		}
		if e = a.projectFullEvent(r.Context(), tx, now, p, status); e != nil {
			return nil, e
		}
		return map[string]any{"beforeBp": before, "afterBp": after, "status": status}, nil
	})
}

// projectFullEvent 进度达到 100% 进入待结项时通知负责人。
func (a *App) projectFullEvent(ctx context.Context, tx *sql.Tx, now time.Time, p Project, status string) error {
	if status != "pending_close" {
		return nil
	}
	return a.emitEvent(ctx, tx, now, notifyEvent{Key: "project.full:" + p.ID + ":" + newID(), Kind: "project.full", ProjectID: p.ID, Title: "项目进度已达 100.00%：" + p.Name, Summary: "项目已进入待结项，请处理剩余事项后结项", Recipients: []string{p.OwnerID}})
}

// progressCheck 重新计算校验：初始进度 + 全部流水差额应等于当前进度；不一致只告警，不自动纠正。
func (a *App) progressCheck(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "project.view")
	if !ok {
		return
	}
	p, _, _, err := a.projectFor(r, u, r.PathValue("id"), "")
	if err != nil {
		failErr(w, err)
		return
	}
	var sum sql.NullInt64
	_ = a.collab.db.QueryRowContext(r.Context(), `SELECT SUM(delta_bp) FROM progress_entries WHERE project_id = ?`, p.ID).Scan(&sum)
	expected := p.InitialBp + int(sum.Int64)
	writeJSON(w, 200, map[string]any{"consistent": expected == p.CurrentBp, "currentBp": p.CurrentBp, "recalculatedBp": expected})
}

// closeProject 结项：进度 100.00%，无未处理验收、改期申请与未完成工作项。
func (a *App) closeProject(w http.ResponseWriter, r *http.Request) {
	a.projectLifecycle(w, r, "project.close")
}
func (a *App) archiveProject(w http.ResponseWriter, r *http.Request) {
	a.projectLifecycle(w, r, "project.archive")
}
func (a *App) reopenProject(w http.ResponseWriter, r *http.Request) {
	a.projectLifecycle(w, r, "project.reopen")
}

func (a *App) projectLifecycle(w http.ResponseWriter, r *http.Request, perm string) {
	u, ok := a.require(w, r, perm)
	if !ok {
		return
	}
	var in struct {
		Reason          string `json:"reason"`          // 原因，重新打开必填
		ExpectedVersion int64  `json:"expectedVersion"` // 项目版本
	}
	if !decode(w, r, &in) {
		return
	}
	in.Reason = strings.TrimSpace(in.Reason)
	if utf8.RuneCountInString(in.Reason) > 2000 || (perm == "project.reopen" && in.Reason == "") {
		fail(w, 400, "重新打开必须填写原因，原因最多 2000 字")
		return
	}
	p, _, _, err := a.projectFor(r, u, r.PathValue("id"), perm)
	if err != nil {
		failErr(w, err)
		return
	}
	now := a.now()
	err = a.collab.write(r.Context(), func(tx *sql.Tx) error {
		cur, e := loadProject(r.Context(), tx, p.ID)
		if e != nil {
			return e
		}
		if cur.Version != in.ExpectedVersion {
			return httpError(409, "项目已被他人修改，请刷新后重试")
		}
		action := ""
		switch perm {
		case "project.close":
			if cur.ArchivedAt != nil || cur.Status == "closed" {
				return httpError(409, "项目已结项或已归档")
			}
			if cur.CurrentBp != maxBp {
				return httpError(409, "结项要求进度为 100.00%")
			}
			var open, pending int
			_ = tx.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM work_items WHERE project_id = ? AND status NOT IN ('done','cancelled')`, p.ID).Scan(&open)
			_ = tx.QueryRowContext(r.Context(), `SELECT (SELECT COUNT(*) FROM deadline_requests d JOIN work_items w ON w.id = d.work_id WHERE w.project_id = ? AND d.status = 'pending') +
				(SELECT COUNT(*) FROM work_acceptances c JOIN work_items w ON w.id = c.work_id WHERE w.project_id = ? AND c.status = 'pending')`, p.ID, p.ID).Scan(&pending)
			if open > 0 || pending > 0 {
				return httpError(409, fmt.Sprintf("仍有 %d 个未完成工作项、%d 个待处理申请或验收，请完成或有理由地取消后再结项", open, pending))
			}
			_, e = tx.ExecContext(r.Context(), `UPDATE projects SET status = 'closed', updated_at = ?, version = version + 1 WHERE id = ?`, ms(now), p.ID)
			action = "project.close"
		case "project.archive":
			if cur.ArchivedAt != nil {
				return httpError(409, "项目已归档")
			}
			if cur.Status != "closed" {
				return httpError(409, "只有已结项的项目可以归档")
			}
			_, e = tx.ExecContext(r.Context(), `UPDATE projects SET archived_at = ?, updated_at = ?, version = version + 1 WHERE id = ?`, ms(now), ms(now), p.ID)
			action = "project.archive"
		case "project.reopen":
			if cur.ArchivedAt == nil && cur.Status != "closed" {
				return httpError(409, "只有已结项或已归档的项目需要重新打开")
			}
			next := "in_progress"
			if cur.CurrentBp >= maxBp {
				next = "pending_close"
			}
			_, e = tx.ExecContext(r.Context(), `UPDATE projects SET archived_at = NULL, status = ?, updated_at = ?, version = version + 1 WHERE id = ?`, next, ms(now), p.ID)
			action = "project.reopen"
		}
		if e != nil {
			return e
		}
		if action == "project.archive" {
			// 归档后停止相关待发提醒。
			if _, e = tx.ExecContext(r.Context(), `UPDATE reminder_jobs SET state = 'void', updated_at = ? WHERE state = 'pending' AND work_id IN (SELECT id FROM work_items WHERE project_id = ?)`, ms(now), p.ID); e != nil {
				return e
			}
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: action, ResourceKind: "project", ResourceID: p.ID, ProjectID: p.ID, Before: map[string]any{"status": cur.Status, "archived": cur.ArchivedAt != nil}, Reason: in.Reason, RequestID: requestID(r)})
	})
	if err != nil {
		failErr(w, err)
		return
	}
	updated, _ := loadProject(r.Context(), a.collab.db, p.ID)
	writeJSON(w, 200, map[string]any{"project": updated})
}
