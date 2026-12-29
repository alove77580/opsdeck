// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// reminderNode 是一个计划提醒节点。
type reminderNode struct {
	Kind string    // advance 提前、day_of 当天、due 到期、overdue 逾期、immediate 创建时立即临期
	At   time.Time // 执行时刻（UTC）
}

// clockOn 返回项目时区某日的指定时刻。
func clockOn(day time.Time, clock string, loc *time.Location) time.Time {
	var h, m int
	fmt.Sscanf(clock, "%d:%d", &h, &m)
	d := day.In(loc)
	return time.Date(d.Year(), d.Month(), d.Day(), h, m, 0, 0, loc).UTC()
}

// nextOverdue 返回严格晚于 after 的下一个逾期提醒时刻（每日提醒时刻）。
func nextOverdue(after time.Time, policy ReminderPolicy, loc *time.Location) time.Time {
	t := clockOn(after, policy.DailyTime, loc)
	for !t.After(after) {
		t = clockOn(t.In(loc).AddDate(0, 0, 1), policy.DailyTime, loc)
	}
	return t
}

// planReminders 计算提醒节点：提前 N 小时、截止当天提醒时刻、到期、逾期首个每日时刻。
// 当天提醒时刻不早于截止时间时不生成；与提前提醒或到期提醒重合时合并。已错过的节点不追溯，创建时改为立即提醒一次。
func planReminders(deadline, now time.Time, policy ReminderPolicy, loc *time.Location, creation bool) []reminderNode {
	if policy.Paused {
		return nil
	}
	nodes := []reminderNode{}
	var advance time.Time
	if policy.AdvanceHours > 0 {
		advance = deadline.Add(-time.Duration(policy.AdvanceHours) * time.Hour)
		nodes = append(nodes, reminderNode{"advance", advance})
	}
	dayOf := clockOn(deadline, policy.DailyTime, loc)
	if dayOf.Before(deadline) && !dayOf.Equal(advance) && !(policy.AdvanceHours > 0 && absDuration(dayOf.Sub(advance)) < time.Minute) {
		nodes = append(nodes, reminderNode{"day_of", dayOf})
	}
	nodes = append(nodes, reminderNode{"due", deadline})
	if policy.OverdueEveryDays > 0 {
		nodes = append(nodes, reminderNode{"overdue", nextOverdue(deadline, policy, loc)})
	}
	out := []reminderNode{}
	missedBeforeDue := false
	for _, n := range nodes {
		if n.At.After(now) {
			out = append(out, n)
			continue
		}
		if n.Kind == "advance" || n.Kind == "day_of" {
			missedBeforeDue = true
		}
	}
	// 截止时间已过（例如恢复已取消的工作项）：只安排下一个逾期提醒。
	if !deadline.After(now) && policy.OverdueEveryDays > 0 {
		hasOverdue := false
		for _, n := range out {
			hasOverdue = hasOverdue || n.Kind == "overdue"
		}
		if !hasOverdue {
			out = append(out, reminderNode{"overdue", nextOverdue(now, policy, loc)})
		}
	}
	if creation && missedBeforeDue && deadline.After(now) {
		out = append([]reminderNode{{"immediate", now}}, out...)
	}
	return out
}

func absDuration(d time.Duration) time.Duration {
	if d < 0 {
		return -d
	}
	return d
}

// voidReminders 作废工作项全部待执行提醒（完成、取消、改期前调用）。
func voidReminders(ctx context.Context, tx *sql.Tx, workID string, now time.Time) error {
	_, err := tx.ExecContext(ctx, `UPDATE reminder_jobs SET state = 'void', updated_at = ? WHERE work_id = ? AND state = 'pending'`, ms(now), workID)
	return err
}

// scheduleReminders 作废旧截止版本的计划并按当前版本生成新计划；完成或取消状态不生成。
func (a *App) scheduleReminders(ctx context.Context, tx *sql.Tx, x WorkItem, p Project, now time.Time, creation bool) error {
	if err := voidReminders(ctx, tx, x.ID, now); err != nil {
		return err
	}
	if x.Status == "done" || x.Status == "cancelled" || p.ArchivedAt != nil {
		return nil
	}
	loc := projectLocation(p)
	for _, n := range planReminders(x.DeadlineAt, now, p.ReminderPolicy, loc, creation) {
		window := n.At.In(loc).Format("2006-01-02T15:04")
		if _, err := tx.ExecContext(ctx, `INSERT INTO reminder_jobs(id, work_id, deadline_version, kind, due_at, window_key, state, created_at, updated_at) VALUES(?,?,?,?,?,?, 'pending', ?, ?)
			ON CONFLICT(work_id, deadline_version, kind, window_key) DO UPDATE SET state = 'pending', due_at = excluded.due_at, updated_at = excluded.updated_at`,
			newID(), x.ID, x.DeadlineVersion, n.Kind, ms(n.At), window, ms(now), ms(now)); err != nil {
			return err
		}
	}
	return nil
}

// rebuildProjectReminders 项目提醒规则变化后重建全部未完成工作项的计划。
func (a *App) rebuildProjectReminders(ctx context.Context, tx *sql.Tx, projectID string, now time.Time) error {
	p, err := loadProject(ctx, tx, projectID)
	if err != nil {
		return err
	}
	rows, err := tx.QueryContext(ctx, `SELECT id FROM work_items WHERE project_id = ? AND status NOT IN ('done','cancelled')`, projectID)
	if err != nil {
		return err
	}
	ids := []string{}
	for rows.Next() {
		var id string
		_ = rows.Scan(&id)
		ids = append(ids, id)
	}
	rows.Close()
	for _, id := range ids {
		x, err := loadWork(ctx, tx, id, now)
		if err != nil {
			return err
		}
		if err = a.scheduleReminders(ctx, tx, x, p, now, false); err != nil {
			return err
		}
	}
	return nil
}

var reminderTitles = map[string]string{"advance": "工作临近截止", "immediate": "工作临近截止", "day_of": "工作今天到期", "due": "工作已到截止时间", "overdue": "工作已逾期"}

// runReminderScan 扫描到期提醒：同一工作项只投递当前仍有意义的最近一条，停机期间累积的旧提醒作废，不集中补发。
// 发送前复查截止版本与状态；逾期提醒触发后按规则安排下一次。
func (a *App) runReminderScan(ctx context.Context, now time.Time) error {
	return a.collab.write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id, work_id, deadline_version, kind, due_at FROM reminder_jobs WHERE state = 'pending' AND due_at <= ? AND (lease_until IS NULL OR lease_until < ?) ORDER BY work_id, due_at`, ms(now), ms(now))
		if err != nil {
			return err
		}
		type job struct {
			id, work, kind string
			version        int
			due            int64
		}
		latest := map[string]job{}
		stale := []string{}
		for rows.Next() {
			var j job
			_ = rows.Scan(&j.id, &j.work, &j.version, &j.kind, &j.due)
			if prev, ok := latest[j.work]; ok {
				stale = append(stale, prev.id)
			}
			latest[j.work] = j
		}
		rows.Close()
		for _, id := range stale {
			if _, err = tx.ExecContext(ctx, `UPDATE reminder_jobs SET state = 'void', updated_at = ? WHERE id = ?`, ms(now), id); err != nil {
				return err
			}
		}
		for _, j := range latest {
			if _, err = tx.ExecContext(ctx, `UPDATE reminder_jobs SET state = 'generated', lease_until = ?, updated_at = ? WHERE id = ?`, ms(now.Add(time.Minute)), ms(now), j.id); err != nil {
				return err
			}
			x, err := loadWork(ctx, tx, j.work, now)
			if err != nil {
				continue
			}
			p, err := loadProject(ctx, tx, x.ProjectID)
			if err != nil {
				continue
			}
			// 版本或状态已变化（改期、完成、取消、归档）则作废，不再发送。
			if x.DeadlineVersion != j.version || x.Status == "done" || x.Status == "cancelled" || p.ArchivedAt != nil || p.ReminderPolicy.Paused {
				if _, err = tx.ExecContext(ctx, `UPDATE reminder_jobs SET state = 'void', updated_at = ? WHERE id = ?`, ms(now), j.id); err != nil {
					return err
				}
				continue
			}
			loc := projectLocation(p)
			g, _ := loadRelationGraph(ctx, tx)
			window := fromMS(j.due).In(loc).Format("2006-01-02T15:04")
			summary := fmt.Sprintf("%s：%s，截止 %s", x.Key, x.Title, x.DeadlineAt.In(loc).Format("2006-01-02 15:04"))
			if err = a.emitEvent(ctx, tx, now, notifyEvent{Key: fmt.Sprintf("reminder:%s:%s:%d:%s", x.ID, j.kind, x.DeadlineVersion, window), Kind: "reminder." + j.kind, ProjectID: p.ID, WorkID: x.ID,
				Title: reminderTitles[j.kind] + "：" + x.Key, Summary: summary, Recipients: []string{x.AssigneeID, g.manager(p.ID, x.AssigneeID)}, Urgent: x.Priority == "urgent"}); err != nil {
				return err
			}
			if j.kind == "overdue" && p.ReminderPolicy.OverdueEveryDays > 0 {
				next := clockOn(fromMS(j.due).In(loc).AddDate(0, 0, p.ReminderPolicy.OverdueEveryDays), p.ReminderPolicy.DailyTime, loc)
				for !next.After(now) {
					next = clockOn(next.In(loc).AddDate(0, 0, p.ReminderPolicy.OverdueEveryDays), p.ReminderPolicy.DailyTime, loc)
				}
				if _, err = tx.ExecContext(ctx, `INSERT INTO reminder_jobs(id, work_id, deadline_version, kind, due_at, window_key, state, created_at, updated_at) VALUES(?,?,?, 'overdue', ?,?, 'pending', ?, ?)
					ON CONFLICT(work_id, deadline_version, kind, window_key) DO NOTHING`, newID(), x.ID, x.DeadlineVersion, ms(next), next.In(loc).Format("2006-01-02T15:04"), ms(now), ms(now)); err != nil {
					return err
				}
			}
		}
		return nil
	})
}
