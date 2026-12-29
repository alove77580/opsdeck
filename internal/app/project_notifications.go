// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"sort"
	"strings"
	"time"
)

// projectEventKinds 是可订阅的项目事件类型。
var projectEventKinds = map[string]string{
	"work.assigned":             "工作分配",
	"work.transferred":          "工作转交",
	"work.completed":            "工作完成",
	"work.blocked":              "工作阻塞",
	"work.acceptance.submitted": "提交验收",
	"work.acceptance.returned":  "验收退回",
	"work.acceptance.approved":  "验收通过",
	"deadline.requested":        "改期申请",
	"deadline.decided":          "改期结果",
	"deadline.override":         "例外改期",
	"approval.transferred":      "审批移交",
	"reminder.advance":          "临期提醒",
	"reminder.immediate":        "临期提醒（创建时）",
	"reminder.day_of":           "当天到期提醒",
	"reminder.due":              "到期提醒",
	"reminder.overdue":          "逾期提醒",
	"progress.adjusted":         "进度人工纠正",
	"progress.reversed":         "进度冲回",
	"project.full":              "进度达到 100%",
	"approver.invalid":          "审批人失效",
	"delivery.failed":           "外部发送持续失败",
}

// notifyEvent 是一次业务通知事件；与业务更新在同一事务写入，外部发送通过发件箱异步完成。
type notifyEvent struct {
	Key        string   // 唯一业务事件键，用于去重
	Kind       string   // 事件类型
	ProjectID  string   // 关联项目
	WorkID     string   // 关联工作项
	Title      string   // 标题
	Summary    string   // 脱敏摘要，不含描述、附件和凭据
	Recipients []string // 收件人，自动去重
	Exclude    string   // 排除的用户（通常为操作人本人）
	Urgent     bool     // 是否紧急
}

// emitEvent 写入事件、站内通知与外部投递记录；同一用户兼任多个身份只生成一份。
func (a *App) emitEvent(ctx context.Context, tx *sql.Tx, now time.Time, ev notifyEvent) error {
	eventID := newID()
	payload, _ := json.Marshal(map[string]any{"title": ev.Title, "urgent": ev.Urgent})
	res, err := tx.ExecContext(ctx, `INSERT INTO notification_events(id, event_key, kind, project_id, work_id, payload, occurred_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(event_key) DO NOTHING`,
		eventID, ev.Key, ev.Kind, nullString(ev.ProjectID), nullString(ev.WorkID), string(payload), ms(now))
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil
	}
	seen := map[string]bool{"": true, ev.Exclude: ev.Exclude != ""}
	for _, rid := range ev.Recipients {
		if seen[rid] {
			continue
		}
		seen[rid] = true
		if a.accountState(ctx, rid) != "active" {
			continue
		}
		if _, err = tx.ExecContext(ctx, `INSERT INTO inbox_messages(id, event_id, recipient_id, title, summary, created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(event_id, recipient_id) DO NOTHING`,
			newID(), eventID, rid, ev.Title, notificationText(ev.Summary, 500), ms(now)); err != nil {
			return err
		}
		if err = a.queueDeliveries(ctx, tx, now, eventID, ev, rid); err != nil {
			return err
		}
	}
	return nil
}

// queueDeliveries 按收件人的渠道绑定、订阅事件与渠道授权生成待发记录。
func (a *App) queueDeliveries(ctx context.Context, tx *sql.Tx, now time.Time, eventID string, ev notifyEvent, recipient string) error {
	rows, err := tx.QueryContext(ctx, `SELECT b.channel_id, b.project_id, b.event_kinds FROM notification_bindings b WHERE b.user_id = ? AND b.enabled = 1`, recipient)
	if err != nil {
		return err
	}
	type binding struct{ channel, project, kinds string }
	list := []binding{}
	for rows.Next() {
		var b binding
		_ = rows.Scan(&b.channel, &b.project, &b.kinds)
		list = append(list, b)
	}
	rows.Close()
	queued := map[string]bool{}
	for _, b := range list {
		if b.project != "" && b.project != ev.ProjectID {
			continue
		}
		var kinds []string
		_ = json.Unmarshal([]byte(b.kinds), &kinds)
		subscribed := false
		for _, k := range kinds {
			subscribed = subscribed || k == ev.Kind
		}
		if !subscribed || queued[b.channel] || !channelGranted(ctx, tx, b.channel, ev.ProjectID) {
			continue
		}
		queued[b.channel] = true
		if _, err = tx.ExecContext(ctx, `INSERT INTO notification_deliveries(id, event_id, recipient_id, channel_id, dedupe_key, title, summary, status, next_attempt_at, urgent, created_at, updated_at)
			VALUES(?,?,?,?,?,?,?, 'pending', ?,?,?,?) ON CONFLICT(dedupe_key) DO NOTHING`,
			newID(), eventID, recipient, b.channel, ev.Key+"|"+recipient+"|"+b.channel, ev.Title, notificationText(ev.Summary, 200), ms(now), ev.Urgent, ms(now), ms(now)); err != nil {
			return err
		}
	}
	return nil
}

func channelGranted(ctx context.Context, q queryer, channelID, projectID string) bool {
	var n int
	_ = q.QueryRowContext(ctx, `SELECT COUNT(*) FROM notification_channel_grants WHERE channel_id = ? AND (project_id = '' OR project_id = ?)`, channelID, projectID).Scan(&n)
	return n > 0
}

// inboxNotifications 读取本人站内项目通知；已失去访问权的工作项只显示受限状态，不暴露正文。
func (a *App) inboxNotifications(ctx context.Context, u User) []MyNotification {
	rows, err := a.collab.db.QueryContext(ctx, `SELECT m.id, m.title, m.summary, m.read_at IS NOT NULL, m.created_at, e.kind, COALESCE(e.project_id,''), COALESCE(e.work_id,'')
		FROM inbox_messages m JOIN notification_events e ON e.id = m.event_id WHERE m.recipient_id = ? AND m.hidden_at IS NULL ORDER BY m.created_at DESC LIMIT 200`, u.ID)
	if err != nil {
		log.Printf("读取站内项目通知失败：%v", err)
		return nil
	}
	type row struct {
		n                       MyNotification
		projectID, workID, kind string
	}
	list := []row{}
	for rows.Next() {
		var x row
		var id string
		var at int64
		_ = rows.Scan(&id, &x.n.Title, &x.n.Summary, &x.n.Read, &at, &x.kind, &x.projectID, &x.workID)
		x.n.Key, x.n.Source, x.n.Created, x.n.Status, x.n.Context = "inbox:"+id, "project", fromMS(at), x.kind, projectEventKinds[x.kind]
		x.n.ProjectID, x.n.WorkID = x.projectID, x.workID
		list = append(list, x)
	}
	rows.Close()
	z, _ := a.loadAuthz(ctx, u.ID)
	out := []MyNotification{}
	for _, x := range list {
		if x.workID != "" {
			visible := false
			if wi, err := loadWork(ctx, a.collab.db, x.workID, a.now()); err == nil {
				if ref, err := a.workRefFor(ctx, a.collab.db, wi, u.ID); err == nil {
					visible = z.canWork("work.view", ref)
				}
			}
			if !visible {
				x.n.Summary, x.n.WorkID, x.n.Restricted = "无权访问或资源已归档", "", true
			}
		} else if x.projectID != "" {
			if ref, err := a.projectRefFor(ctx, a.collab.db, x.projectID, u.ID); err != nil || !z.canProject("project.view", ref) {
				x.n.Summary, x.n.ProjectID, x.n.Restricted = "无权访问或资源已归档", "", true
			}
		}
		out = append(out, x.n)
	}
	return out
}

// updateInbox 标记本人站内通知已读或清空，不影响他人或审计记录。
func (a *App) updateInbox(ctx context.Context, u User, action string, keys []string, all bool) error {
	now := a.now()
	return a.collab.write(ctx, func(tx *sql.Tx) error {
		column := "read_at"
		if action == "clear" {
			column = "hidden_at"
		}
		if all {
			_, err := tx.ExecContext(ctx, `UPDATE inbox_messages SET `+column+` = ? WHERE recipient_id = ? AND `+column+` IS NULL`, ms(now), u.ID)
			return err
		}
		for _, key := range keys {
			id := strings.TrimPrefix(key, "inbox:")
			if _, err := tx.ExecContext(ctx, `UPDATE inbox_messages SET `+column+` = ? WHERE id = ? AND recipient_id = ? AND `+column+` IS NULL`, ms(now), id, u.ID); err != nil {
				return err
			}
		}
		return nil
	})
}

// BindingView 是本人渠道绑定页面数据，不返回任何渠道配置明文。
type BindingView struct {
	Channels []struct {
		ID        string `json:"id"`        // 渠道编号
		Name      string `json:"name"`      // 渠道名称
		Kind      string `json:"kind"`      // 渠道类型
		ProjectID string `json:"projectId"` // 授权限定项目，空表示全部
	} `json:"channels"` // 允许本人绑定的渠道
	Bindings []NotificationBinding `json:"bindings"` // 当前绑定
	Events   map[string]string     `json:"events"`   // 可订阅事件
}

// NotificationBinding 是用户渠道绑定。
type NotificationBinding struct {
	ChannelID  string   `json:"channelId"`  // 渠道
	ProjectID  string   `json:"projectId"`  // 项目限制
	EventKinds []string `json:"eventKinds"` // 订阅事件
	Enabled    bool     `json:"enabled"`    // 是否启用
}

func (a *App) getMyBindings(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	view := BindingView{Events: projectEventKinds, Bindings: []NotificationBinding{}}
	channels := map[string]NotificationChannel{}
	for _, c := range a.notificationSnapshot() {
		channels[c.ID] = c
	}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT channel_id, project_id FROM notification_channel_grants ORDER BY channel_id, project_id`)
	if err != nil {
		failErr(w, err)
		return
	}
	for rows.Next() {
		var cid, pid string
		_ = rows.Scan(&cid, &pid)
		if c, ok := channels[cid]; ok {
			view.Channels = append(view.Channels, struct {
				ID        string `json:"id"`
				Name      string `json:"name"`
				Kind      string `json:"kind"`
				ProjectID string `json:"projectId"`
			}{c.ID, c.Name, c.Kind, pid})
		}
	}
	rows.Close()
	rows, err = a.collab.db.QueryContext(r.Context(), `SELECT channel_id, project_id, event_kinds, enabled FROM notification_bindings WHERE user_id = ? ORDER BY channel_id`, u.ID)
	if err != nil {
		failErr(w, err)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var b NotificationBinding
		var kinds string
		_ = rows.Scan(&b.ChannelID, &b.ProjectID, &kinds, &b.Enabled)
		_ = json.Unmarshal([]byte(kinds), &b.EventKinds)
		view.Bindings = append(view.Bindings, b)
	}
	writeJSON(w, 200, view)
}

// saveMyBindings 保存本人绑定；只能选择管理员明确授权的渠道。
func (a *App) saveMyBindings(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Bindings []NotificationBinding `json:"bindings"` // 完整绑定集合
	}
	if !decode(w, r, &in) {
		return
	}
	if len(in.Bindings) > 50 {
		fail(w, 400, "绑定数量过多")
		return
	}
	now := a.now()
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		if _, e := tx.ExecContext(r.Context(), `DELETE FROM notification_bindings WHERE user_id = ?`, u.ID); e != nil {
			return e
		}
		for _, b := range in.Bindings {
			if !channelGranted(r.Context(), tx, b.ChannelID, b.ProjectID) {
				return httpError(403, "所选渠道未授权给个人使用")
			}
			if b.ProjectID != "" {
				var n int
				_ = tx.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM notification_channel_grants WHERE channel_id = ? AND (project_id = '' OR project_id = ?)`, b.ChannelID, b.ProjectID).Scan(&n)
				if n == 0 {
					return httpError(403, "该渠道未授权用于此项目")
				}
			}
			for _, k := range b.EventKinds {
				if projectEventKinds[k] == "" {
					return httpError(400, "订阅事件无效")
				}
			}
			kinds, _ := json.Marshal(uniqueStrings(b.EventKinds))
			if _, e := tx.ExecContext(r.Context(), `INSERT INTO notification_bindings(id, user_id, channel_id, project_id, event_kinds, enabled, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)`,
				newID(), u.ID, b.ChannelID, b.ProjectID, string(kinds), b.Enabled, ms(now), ms(now)); e != nil {
				if strings.Contains(e.Error(), "UNIQUE") {
					return httpError(400, "同一渠道和项目只能绑定一次")
				}
				return e
			}
		}
		return nil
	})
	if err != nil {
		failErr(w, err)
		return
	}
	a.getMyBindings(w, r)
}

// ChannelGrant 是渠道授权记录。
type ChannelGrant struct {
	ChannelID string `json:"channelId"` // 渠道
	ProjectID string `json:"projectId"` // 限定项目，空表示全部
}

func (a *App) listChannelGrants(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, "notification.manage"); !ok {
		return
	}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT channel_id, project_id FROM notification_channel_grants ORDER BY channel_id, project_id`)
	if err != nil {
		failErr(w, err)
		return
	}
	defer rows.Close()
	out := []ChannelGrant{}
	for rows.Next() {
		var g ChannelGrant
		_ = rows.Scan(&g.ChannelID, &g.ProjectID)
		out = append(out, g)
	}
	writeJSON(w, 200, out)
}

// saveChannelGrants 整体保存可供个人绑定的渠道；撤销授权时停用相关未发送记录。
func (a *App) saveChannelGrants(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "notification.manage")
	if !ok {
		return
	}
	var in struct {
		Grants []ChannelGrant `json:"grants"` // 完整授权集合
	}
	if !decode(w, r, &in) {
		return
	}
	known := map[string]bool{}
	for _, c := range a.notificationSnapshot() {
		known[c.ID] = true
	}
	now := a.now()
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		if _, e := tx.ExecContext(r.Context(), `DELETE FROM notification_channel_grants`); e != nil {
			return e
		}
		for _, g := range in.Grants {
			if !known[g.ChannelID] {
				return httpError(400, "渠道不存在")
			}
			if _, e := tx.ExecContext(r.Context(), `INSERT OR IGNORE INTO notification_channel_grants(channel_id, project_id, granted_by, granted_at) VALUES(?,?,?,?)`, g.ChannelID, g.ProjectID, u.ID, ms(now)); e != nil {
				return e
			}
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "notification.grants", ResourceKind: "notification", After: in.Grants, RequestID: requestID(r)})
	})
	if err != nil {
		failErr(w, err)
		return
	}
	a.listChannelGrants(w, r)
}

// DeliveryRecord 是外部发送记录，错误已脱敏。
type DeliveryRecord struct {
	ID            string     `json:"id"`               // 编号
	RecipientName string     `json:"recipientName"`    // 收件人
	ChannelID     string     `json:"channelId"`        // 渠道
	ChannelName   string     `json:"channelName"`      // 渠道名称
	Title         string     `json:"title"`            // 标题
	Status        string     `json:"status"`           // 状态
	Attempts      int        `json:"attempts"`         // 尝试次数
	NextAttemptAt time.Time  `json:"nextAttemptAt"`    // 下次时间
	LastError     string     `json:"lastError"`        // 脱敏错误
	SentAt        *time.Time `json:"sentAt,omitempty"` // 成功时间
	CreatedAt     time.Time  `json:"createdAt"`        // 创建时间
}

func (a *App) listDeliveries(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, "notification.manage"); !ok {
		return
	}
	names := map[string]string{}
	for _, c := range a.notificationSnapshot() {
		names[c.ID] = c.Name
	}
	where := "1=1"
	args := []any{}
	if s := r.URL.Query().Get("status"); s != "" {
		where, args = "status = ?", append(args, s)
	}
	rows, err := a.collab.db.QueryContext(r.Context(), `SELECT id, recipient_id, channel_id, title, status, attempts, next_attempt_at, last_error, sent_at, created_at FROM notification_deliveries WHERE `+where+` ORDER BY created_at DESC LIMIT 2000`, args...)
	if err != nil {
		failErr(w, err)
		return
	}
	defer rows.Close()
	out := []DeliveryRecord{}
	for rows.Next() {
		var d DeliveryRecord
		var recipient string
		var next, created int64
		var sent sql.NullInt64
		_ = rows.Scan(&d.ID, &recipient, &d.ChannelID, &d.Title, &d.Status, &d.Attempts, &next, &d.LastError, &sent, &created)
		d.RecipientName, d.ChannelName, d.NextAttemptAt, d.SentAt, d.CreatedAt = a.displayName(recipient), names[d.ChannelID], fromMS(next), timePtr(sent), fromMS(created)
		out = append(out, d)
	}
	page, size := pageParams(r)
	writeJSON(w, 200, paginate(out, page, size))
}

// retryDelivery 人工重试失败记录，重置为待发并立即唤醒发件箱。
func (a *App) retryDelivery(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "notification.manage")
	if !ok {
		return
	}
	now := a.now()
	err := a.collab.write(r.Context(), func(tx *sql.Tx) error {
		res, e := tx.ExecContext(r.Context(), `UPDATE notification_deliveries SET status = 'pending', next_attempt_at = ?, lease_until = NULL, updated_at = ? WHERE id = ? AND status = 'failed'`, ms(now), ms(now), r.PathValue("id"))
		if e != nil {
			return e
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return httpError(409, "只有最终失败的记录可以人工重试")
		}
		return writeAudit(r.Context(), tx, now, auditEntry{ActorID: u.ID, ActorName: userDisplay(u), Action: "notification.retry", ResourceKind: "delivery", ResourceID: r.PathValue("id"), RequestID: requestID(r)})
	})
	if err != nil {
		failErr(w, err)
		return
	}
	a.wakeScheduler()
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// deliveryBackoff 默认外部重试：失败后 1、5、15、60 分钟，四次重试仍失败记为最终失败。
var deliveryBackoff = []time.Duration{time.Minute, 5 * time.Minute, 15 * time.Minute, 60 * time.Minute}

// inQuietHours 判断项目时区下是否处于免打扰时段，返回结束时刻。
func inQuietHours(now time.Time, policy ReminderPolicy, loc *time.Location) (bool, time.Time) {
	if policy.QuietStart == policy.QuietEnd {
		return false, now
	}
	local := now.In(loc)
	parse := func(s string) time.Time {
		var h, m int
		fmt.Sscanf(s, "%d:%d", &h, &m)
		return time.Date(local.Year(), local.Month(), local.Day(), h, m, 0, 0, loc)
	}
	start, end := parse(policy.QuietStart), parse(policy.QuietEnd)
	if start.Before(end) {
		if !local.Before(start) && local.Before(end) {
			return true, end
		}
		return false, now
	}
	// 跨午夜：例如 22:00 至次日 08:00。
	if !local.Before(start) {
		return true, end.AddDate(0, 0, 1)
	}
	if local.Before(end) {
		return true, end
	}
	return false, now
}

// runDeliveries 领取到期的外部投递，事务外发送；发送前复查收件人、渠道授权与目标访问权。
func (a *App) runDeliveries(ctx context.Context, now time.Time) {
	type job struct {
		id, eventID, recipient, channel, title, summary, projectID, workID string
		attempts                                                           int
		urgent                                                             bool
	}
	jobs := []job{}
	err := a.collab.write(ctx, func(tx *sql.Tx) error {
		// 租约过期的发送中记录回到待发，避免进程中断后永远卡住。
		if _, e := tx.ExecContext(ctx, `UPDATE notification_deliveries SET status = 'pending' WHERE status = 'sending' AND lease_until < ?`, ms(now)); e != nil {
			return e
		}
		rows, e := tx.QueryContext(ctx, `SELECT d.id, d.event_id, d.recipient_id, d.channel_id, d.title, d.summary, d.attempts, d.urgent, COALESCE(e.project_id,''), COALESCE(e.work_id,'')
			FROM notification_deliveries d JOIN notification_events e ON e.id = d.event_id WHERE d.status = 'pending' AND d.next_attempt_at <= ? ORDER BY d.next_attempt_at LIMIT 50`, ms(now))
		if e != nil {
			return e
		}
		for rows.Next() {
			var j job
			_ = rows.Scan(&j.id, &j.eventID, &j.recipient, &j.channel, &j.title, &j.summary, &j.attempts, &j.urgent, &j.projectID, &j.workID)
			jobs = append(jobs, j)
		}
		rows.Close()
		for _, j := range jobs {
			if _, e = tx.ExecContext(ctx, `UPDATE notification_deliveries SET status = 'sending', lease_until = ?, updated_at = ? WHERE id = ?`, ms(now.Add(2*time.Minute)), ms(now), j.id); e != nil {
				return e
			}
		}
		return nil
	})
	if err != nil {
		log.Printf("领取外部通知失败：%v", err)
		return
	}
	channels := map[string]NotificationChannel{}
	for _, c := range a.notificationSnapshot() {
		channels[c.ID] = c
	}
	for _, j := range jobs {
		status, next, lastErr := "succeeded", now, ""
		voidReason := ""
		channel, ok := channels[j.channel]
		switch {
		case !ok:
			voidReason = "渠道已删除"
		case a.accountState(ctx, j.recipient) != "active":
			voidReason = "收件人已停用或删除"
		case !channelGranted(ctx, a.collab.db, j.channel, j.projectID):
			voidReason = "渠道授权已撤销"
		case !a.bindingStillValid(ctx, j.recipient, j.channel, j.projectID):
			voidReason = "收件人已取消订阅"
		case !a.recipientCanSee(ctx, j.recipient, j.projectID, j.workID):
			voidReason = "收件人已失去访问权"
		}
		if voidReason != "" {
			a.finishDelivery(ctx, j.id, "void", now, voidReason, 0)
			continue
		}
		if p, err := loadProject(ctx, a.collab.db, j.projectID); err == nil && !(j.urgent && p.ReminderPolicy.UrgentBypassQuiet) {
			if quiet, end := inQuietHours(now, p.ReminderPolicy, projectLocation(p)); quiet {
				a.finishDelivery(ctx, j.id, "pending", end, "", 0)
				continue
			}
		}
		body := j.summary + "\n详情请登录云舵查看（需具备访问权限）。"
		sendCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		err := a.externalSender(sendCtx, channel, j.title, body, map[string]any{"kind": "project"})
		cancel()
		if err != nil {
			attempt := j.attempts + 1
			lastErr = notificationText(err.Error(), 200)
			if attempt > len(deliveryBackoff) {
				status = "failed"
			} else {
				status, next = "pending", now.Add(deliveryBackoff[attempt-1])
			}
			a.finishDelivery(ctx, j.id, status, next, lastErr, 1)
			if status == "failed" {
				a.reportDeliveryFailure(ctx, now, j.id, j.projectID, j.title)
			}
			continue
		}
		a.finishDelivery(ctx, j.id, "succeeded", now, "", 1)
	}
}

func (a *App) finishDelivery(ctx context.Context, id, status string, next time.Time, lastErr string, attemptDelta int) {
	now := a.now()
	err := a.collab.write(ctx, func(tx *sql.Tx) error {
		sent := any(nil)
		if status == "succeeded" {
			sent = ms(now)
		}
		_, e := tx.ExecContext(ctx, `UPDATE notification_deliveries SET status = ?, next_attempt_at = ?, last_error = ?, attempts = attempts + ?, sent_at = COALESCE(?, sent_at), lease_until = NULL, updated_at = ? WHERE id = ?`,
			status, ms(next), lastErr, attemptDelta, sent, ms(now), id)
		return e
	})
	if err != nil {
		log.Printf("更新外部通知状态失败：%v", err)
	}
}

// reportDeliveryFailure 外部发送持续失败时通知项目负责人或有权的通知管理员。
func (a *App) reportDeliveryFailure(ctx context.Context, now time.Time, deliveryID, projectID, title string) {
	recipients := []string{}
	if p, err := loadProject(ctx, a.collab.db, projectID); err == nil {
		recipients = append(recipients, p.OwnerID)
	}
	_ = a.collab.write(ctx, func(tx *sql.Tx) error {
		return a.emitEvent(ctx, tx, now, notifyEvent{Key: "delivery.failed:" + deliveryID, Kind: "delivery.failed", ProjectID: projectID, Title: "外部通知发送持续失败", Summary: title + "，请在通知配置中查看发送记录并人工重试", Recipients: recipients})
	})
}

func (a *App) bindingStillValid(ctx context.Context, userID, channelID, projectID string) bool {
	rows, err := a.collab.db.QueryContext(ctx, `SELECT project_id FROM notification_bindings WHERE user_id = ? AND channel_id = ? AND enabled = 1`, userID, channelID)
	if err != nil {
		return false
	}
	defer rows.Close()
	for rows.Next() {
		var p string
		_ = rows.Scan(&p)
		if p == "" || p == projectID {
			return true
		}
	}
	return false
}

// recipientCanSee 外部发送前复查收件人仍能访问目标。
func (a *App) recipientCanSee(ctx context.Context, userID, projectID, workID string) bool {
	z, err := a.loadAuthz(ctx, userID)
	if err != nil {
		return false
	}
	if workID != "" {
		x, err := loadWork(ctx, a.collab.db, workID, a.now())
		if err != nil {
			return false
		}
		ref, err := a.workRefFor(ctx, a.collab.db, x, userID)
		return err == nil && z.canWork("work.view", ref)
	}
	if projectID != "" {
		ref, err := a.projectRefFor(ctx, a.collab.db, projectID, userID)
		return err == nil && z.canProject("project.view", ref)
	}
	return true
}

// wakeScheduler 业务提交后唤醒调度循环，尽快投递外部通知。
func (a *App) wakeScheduler() {
	select {
	case a.schedulerWake <- struct{}{}:
	default:
	}
}

// RunCollabScheduler 每分钟扫描提醒计划与外部投递；持久任务全部在数据库中，重启后自动补查。
func (a *App) RunCollabScheduler(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	a.collabTick(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-a.schedulerWake:
		}
		a.collabTick(ctx)
	}
}

func (a *App) collabTick(ctx context.Context) {
	now := a.now()
	if err := a.runReminderScan(ctx, now); err != nil {
		log.Printf("提醒扫描失败：%v", err)
	}
	a.runDeliveries(ctx, now)
	a.cleanupAttachments(ctx, now)
	_ = a.collab.write(ctx, func(tx *sql.Tx) error {
		_, e := tx.ExecContext(ctx, `DELETE FROM idempotency_records WHERE expires_at < ?`, ms(now))
		return e
	})
}

// sortedEventKinds 返回事件类型编码列表，供测试与文档使用。
func sortedEventKinds() []string {
	out := []string{}
	for k := range projectEventKinds {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
