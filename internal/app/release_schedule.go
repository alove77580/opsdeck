// 作者：Lethe；创建日期：2026-11-25。
package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"sort"
	"time"
)

func validateReleaseTime(at *time.Time) error {
	if at != nil && (at.Before(time.Now().Add(10*time.Second)) || at.After(time.Now().Add(365*24*time.Hour))) {
		return errors.New("计划时间需在当前时间至少 10 秒后，且不超过一年")
	}
	return nil
}

func releaseServerDigest(s Server) string {
	raw, _ := json.Marshal(s)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func planRelease(t *Task, at *time.Time, s Server, site *Site, container *Container, compose map[string]any) {
	if at == nil {
		return
	}
	t.Status = "scheduled"
	t.ScheduledFor = at
	t.ReleasePlan = &ScheduledReleasePlan{ServerDigest: releaseServerDigest(s), Site: site, Container: container, Compose: compose}
	t.Events = append(t.Events, Event{At: time.Now(), Message: "已保存定时发布，计划时间：" + at.Format(time.RFC3339) + "；关闭客户端不影响执行。服务停机后 24 小时内补执行，超时自动失效。"})
}

// 修改和取消只允许发生在取得执行名额之前，与调度器共用任务锁。
func (a *App) scheduleReleaseHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		ScheduledFor *time.Time `json:"scheduledFor"`
		Cancel       bool       `json:"cancel"`
	}
	if !decode(w, r, &in) {
		return
	}
	t, err := a.task(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	z, authErr := a.authzFor(r, u.ID)
	if authErr != nil {
		fail(w, 500, "读取发布权限失败")
		return
	}
	if (t.ActorID != u.ID && !z.Super) || !z.canServer(releasePermission(t), t.ServerID) {
		fail(w, 403, "仅发起人或具备该服务器发布权限的超级管理员可管理定时任务")
		return
	}
	if !in.Cancel {
		if in.ScheduledFor == nil {
			fail(w, 400, "请选择计划时间")
			return
		}
		if err := validateReleaseTime(in.ScheduledFor); err != nil {
			fail(w, 400, err.Error())
			return
		}
	}
	if isRemoteScheduledTask(t) {
		if t.Status != "scheduled" {
			fail(w, 409, "任务已开始或已结束，不能修改或取消")
			return
		}
		s, serverErr := a.store.server(t.ServerID)
		if serverErr != nil {
			fail(w, 404, serverErr.Error())
			return
		}
		action := "reschedule"
		req := map[string]any{
			"directory": t.ReleasePlan.RemoteDir,
			"taskId":    t.ID,
		}
		if in.Cancel {
			action = "cancel"
		} else {
			req["triggerAt"] = in.ScheduledFor.UTC().Format(time.RFC3339)
		}
		remoteCtx, cancelRemote := context.WithTimeout(r.Context(), 30*time.Second)
		res, runErr := a.runRemoteSchedule(remoteCtx, s, action, req)
		cancelRemote()
		if runErr != nil {
			fail(w, 502, "联系目标服务器更新定时任务失败："+runErr.Error())
			return
		}
		if res.Conflict {
			_, _ = a.syncRemoteScheduledTask(context.Background(), t.ID)
			fail(w, 409, "远端任务已开始执行或已完成，不能修改或取消，已同步最新状态")
			return
		}
		if !res.OK {
			msg := res.Error
			if msg == "" {
				msg = "目标服务器更新定时任务失败"
			}
			fail(w, 502, msg)
			return
		}
		changed := false
		err = a.updateTask(t.ID, func(x *Task) {
			if x.ReleasePlan == nil || x.Status != "scheduled" {
				return
			}
			changed = true
			now := time.Now()
			if in.Cancel {
				x.Status = "cancelled"
				x.BackupPath = ""
				x.Finished = &now
				x.Events = append(x.Events, Event{At: now, Message: u.Username + " 已取消远端离线定时发布，并清理目标服务器暂存目录"})
			} else {
				plan := *x.ReleasePlan
				if res.Scheduler != "" {
					plan.RemoteScheduler = res.Scheduler
				}
				if res.UnitName != "" {
					plan.RemoteUnit = res.UnitName
				}
				x.ReleasePlan = &plan
				x.ScheduledFor = in.ScheduledFor
				x.Events = append(x.Events, Event{At: now, Message: u.Username + " 修改远端定时发布时间为：" + in.ScheduledFor.Format(time.RFC3339)})
			}
		})
		if err != nil {
			fail(w, 500, "保存定时发布失败")
			return
		}
		if !changed {
			fail(w, 409, "任务已开始或已结束，不能修改或取消")
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
		return
	}
	changed := false
	err = a.updateTask(t.ID, func(x *Task) {
		if x.ReleasePlan == nil || (x.Status != "scheduled" && x.Status != "queued") {
			return
		}
		changed = true
		now := time.Now()
		if in.Cancel {
			x.Status = "cancelled"
			markReleaseSkipped(x, "计划已取消")
			x.Finished = &now
			x.Events = append(x.Events, Event{At: now, Message: u.Username + " 已取消定时发布，未执行远端操作"})
		} else {
			x.Status = "scheduled"
			x.ScheduledFor = in.ScheduledFor
			x.Events = append(x.Events, Event{At: now, Message: u.Username + " 修改计划时间为：" + in.ScheduledFor.Format(time.RFC3339)})
		}
	})
	if err != nil {
		fail(w, 500, "保存定时发布失败")
		return
	}
	if !changed {
		fail(w, 409, "任务已开始或已结束，不能修改或取消")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// 未来任务不占服务器名额；到期后原子激活，重启也不会重复派发。
func (a *App) RunReleaseScheduler(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		if ctx.Err() != nil {
			return
		}
		a.dispatchScheduledReleases()
		a.pollRemoteScheduledTasks(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (a *App) dispatchScheduledReleases() {
	a.store.mu.Lock()
	now := time.Now()
	due := []Task{}
	for _, t := range a.store.state.Tasks {
		if t.Status == "scheduled" && t.ScheduledFor != nil && !t.ScheduledFor.After(now) {
			if t.LocalReported || isRemoteScheduledTask(t) {
				continue
			}
			due = append(due, t)
		}
	}
	a.store.mu.Unlock()
	// 切片按受理顺序保存，计划时间相同的任务保留原顺序。
	sort.SliceStable(due, func(i, j int) bool { return due[i].ScheduledFor.Before(*due[j].ScheduledFor) })
	for _, t := range due {
		if t.Kind == "database" {
			a.activateDatabaseRelease(t)
			continue
		}
		a.activateScheduledRelease(t)
	}
}

func sameReleaseConnection(t, x Task) bool {
	return t.Database != nil && x.Database != nil && t.Database.ConnectionID != "" && t.Database.ConnectionID == x.Database.ConnectionID
}

// 只关联受理时仍有交集的计划，避免历史失败永久阻止重新提交。
// 已激活的同刻任务可能被移动到队尾，仍是尚未激活任务的前序。
func (a *App) scheduleDelayLocked(index int) string {
	t := a.store.state.Tasks[index]
	if err := a.releaseMaintenanceLocked(t.ServerID); err != nil {
		return err.Error()
	}
	if t.Database != nil && t.Database.NeedsReview {
		return "当前计划的数据库结果待核对，禁止重放"
	}
	if t.Database != nil && a.databaseBusy[t.Database.ConnectionID] != "" {
		return "数据库连接正在操作"
	}
	for i, x := range a.store.state.Tasks {
		if index == i {
			continue
		}
		conn := sameReleaseConnection(t, x)
		sites := a.store.state.Discoveries[t.ServerID].Sites
		target := t.ServerID != "" && t.ServerID == x.ServerID && (sameParallelTarget(t, x, sites) || t.Kind == x.Kind && t.Target != "" && t.Target == x.Target)
		if conn && (x.Database.NeedsReview || x.Database.RestoreStatus == "running" || x.Database.Dropping || x.Database.Status == "running" || x.Database.Status == "backing_up") {
			return "同连接数据库操作尚未结束或待人工核对"
		}
		if (conn || target || t.Kind == "compose" && t.ServerID == x.ServerID) && activeStatus(x.Status) {
			return "同连接或发布目标已有排队、执行或待核对任务"
		}
		if x.ScheduledFor == nil || x.ScheduledFor.After(*t.ScheduledFor) || x.ScheduledFor.Equal(*t.ScheduledFor) && (x.Status == "scheduled" || x.Status == "cancelled") && i > index {
			continue
		}
		if x.Status == "scheduled" && (conn || t.ServerID != "" && t.ServerID == x.ServerID && !(parallelReleaseTask(t) && parallelReleaseTask(x) && !target)) {
			return "前序计划尚未取得执行名额"
		}
		if !target && !(conn && t.Database.Database == x.Database.Database && t.Database.Schema == x.Database.Schema) {
			continue
		}
		if x.Finished != nil && x.Finished.Before(t.Created) {
			continue
		}
		if releaseStatus(x) != "succeeded" || conn && (x.Database.Status != "succeeded" || x.Database.RestoreStatus != "") {
			return "同一目标的前序计划未成功或结果未知，请核对后重新安排"
		}
	}
	return ""
}

// 同一原因只记录一次，避免每次轮询重复写盘。
func (a *App) delayScheduledLocked(index int, expired bool) bool {
	if expired {
		return false
	}
	reason := a.scheduleDelayLocked(index)
	if reason == "" {
		return false
	}
	t := &a.store.state.Tasks[index]
	message := "计划延迟：" + reason
	if n := len(t.Events); n == 0 || t.Events[n-1].Message != message {
		previous := *t
		t.Events = append(append([]Event(nil), t.Events...), Event{At: time.Now(), Message: message})
		if err := a.store.saveLocked(); err != nil {
			log.Printf("任务 %s 延迟原因保存失败：%v", t.ID, err)
			*t = previous
		}
	}
	return true
}

func scheduleActivationMessage(t Task, now time.Time, message string) string {
	if delay := now.Sub(*t.ScheduledFor); delay > 3*time.Second {
		return "计划延迟 " + delay.Round(time.Second).String() + "，调度恢复或等待资源后补执行；" + message
	}
	return message
}

func (a *App) activateScheduledRelease(t Task) {
	s, lookupErr := a.store.server(t.ServerID)
	reason := ""
	if t.ReleasePlan == nil || lookupErr != nil || s.ReadOnly {
		reason = "发布计划或服务器已不可用"
	} else if releaseServerDigest(s) != t.ReleasePlan.ServerDigest {
		reason = "服务器配置已变化，请重新确认发布范围"
	} else if time.Since(*t.ScheduledFor) > 24*time.Hour {
		reason = "计划已逾期超过 24 小时，请重新创建"
	} else if !a.userCanServer(context.Background(), t.ActorID, releasePermission(t), s.ID) {
		reason = "发起账号已删除或失去发布权限"
	}
	a.store.mu.Lock()
	index := -1
	for i, x := range a.store.state.Tasks {
		if x.ID == t.ID && x.Status == "scheduled" && x.ScheduledFor != nil && x.ScheduledFor.Equal(*t.ScheduledFor) {
			index = i
			break
		}
	}
	// 授权检查期间可能跨过逾期界限，持锁后按同一时点决定失效或等待。
	expired := time.Since(*t.ScheduledFor) > 24*time.Hour
	if expired {
		reason = "计划已逾期超过 24 小时，请重新创建"
	}
	if index < 0 || a.delayScheduledLocked(index, expired) {
		a.store.mu.Unlock()
		return
	}
	var artifact Artifact
	if t.ArtifactID != "" {
		for _, x := range a.store.state.Artifacts {
			if x.ID == t.ArtifactID {
				artifact = x
				break
			}
		}
		if artifact.ID == "" {
			reason = "定时发布的安装包已不可用"
		}
	}
	previous := a.store.state.Tasks[index]
	t = previous
	t.Events = append([]Event(nil), previous.Events...)
	now := time.Now()
	if reason != "" {
		t.Status = "expired"
		markReleaseSkipped(&t, reason)
		t.Finished = &now
		t.Events = append(t.Events, Event{At: now, Message: "定时发布未执行：" + reason})
	} else {
		t.Status = "queued"
		if t.Kind == "compose" {
			t.Status = "running"
			t.Started = &now
		}
		t.Events = append(t.Events, Event{At: now, Message: scheduleActivationMessage(t, now, "计划时间已到，重新核对发布权限和目标后执行")})
	}
	// 到期的任务排在已经受理的即时任务之后。
	a.store.state.Tasks = append(append(a.store.state.Tasks[:index:index], a.store.state.Tasks[index+1:]...), t)
	if err := a.store.saveLocked(); err != nil {
		last := len(a.store.state.Tasks) - 1
		a.store.state.Tasks = append(a.store.state.Tasks[:index], append([]Task{previous}, a.store.state.Tasks[index:last]...)...)
		a.store.mu.Unlock()
		return
	}
	a.signalReleaseQueueLocked(s.ID)
	a.store.mu.Unlock()
	if reason != "" {
		return
	}
	if t.Kind == "compose" {
		go a.runRemoteTask(s, t, User{ID: t.ActorID, Username: t.Actor}, "compose_release.py", t.ReleasePlan.Compose, 2*time.Hour)
	} else {
		go a.runQueuedRelease(s, t, artifact, t.ReleasePlan.Site, t.ReleasePlan.Container, t.ActorID)
	}
}

func markReleaseSkipped(t *Task, reason string) {
	if t.Database != nil && t.Database.Status == "pending" {
		d := *t.Database
		d.Status, d.Error = "skipped", reason
		t.Database = &d
	}
}
