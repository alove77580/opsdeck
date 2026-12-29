// 作者：Lethe；创建日期：2026-12-14。
package app

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func setupLocalScheduleTestApp(t *testing.T, localToken string) (*App, User, Server) {
	t.Helper()
	t.Setenv("AUTOSHIP_LOCAL_TOKEN", localToken)
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "AdminPass!12345")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD_FILE", "")
	a, err := New(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatalf("初始化测试应用失败：%v", err)
	}
	t.Cleanup(func() { _ = a.Close() })

	a.store.mu.Lock()
	var actor User
	if len(a.store.state.Users) > 0 {
		actor = a.store.state.Users[0]
	}
	srv := Server{
		ID:        "11111111111111111111111111111111",
		Name:      "测试服务器",
		Host:      "127.0.0.1",
		Port:      22,
		Username:  "root",
		BackupDir: "/var/backups/autoship",
	}
	a.store.state.Servers = append(a.store.state.Servers, srv)
	if err := a.store.saveLocked(); err != nil {
		a.store.mu.Unlock()
		t.Fatalf("保存测试服务器失败：%v", err)
	}
	a.store.mu.Unlock()
	return a, actor, srv
}

func TestRemoteScheduledNotDispatchedLocally(t *testing.T) {
	const token = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
	a, actor, srv := setupLocalScheduleTestApp(t, token)

	past := time.Now().Add(-2 * time.Minute)
	task := Task{
		ID:           "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		ServerID:     srv.ID,
		ServerName:   srv.Name,
		Kind:         "site",
		Target:       "site-1",
		TargetName:   "官网",
		Status:       "scheduled",
		Actor:        actor.Username,
		ActorID:      actor.ID,
		Created:      time.Now().Add(-5 * time.Minute),
		ScheduledFor: &past,
		BackupPath:   "/var/backups/autoship/" + srv.ID + "/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		ReleasePlan: &ScheduledReleasePlan{
			ServerDigest:    releaseServerDigest(srv),
			RemoteScheduled: true,
			RemoteScheduler: "systemd",
			RemoteDir:       "/var/backups/autoship/" + srv.ID + "/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			RemoteUnit:      "autoship-sched-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		},
		Events: []Event{{At: time.Now().Add(-5 * time.Minute), Message: "已预置到目标服务器（systemd）"}},
	}
	a.store.mu.Lock()
	a.store.state.Tasks = append(a.store.state.Tasks, task)
	if err := a.store.saveLocked(); err != nil {
		a.store.mu.Unlock()
		t.Fatalf("保存测试任务失败：%v", err)
	}
	a.store.mu.Unlock()

	// 到点后 dispatchScheduledReleases 必须跳过 RemoteScheduled 任务，绝不在本地重复派发。
	a.dispatchScheduledReleases()

	got, err := a.task(task.ID)
	if err != nil {
		t.Fatalf("读取任务失败：%v", err)
	}
	if got.Status != "scheduled" {
		t.Fatalf("期望远端离线定时任务保持 scheduled，不被本地派发，实际状态：%s", got.Status)
	}
}

func TestRemoteScheduleSyncBackfillsEventsStatusAndBackup(t *testing.T) {
	const token = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
	a, actor, srv := setupLocalScheduleTestApp(t, token)

	past := time.Now().Add(-3 * time.Minute).UTC()
	remoteDir := "/var/backups/autoship/" + srv.ID + "/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	task := Task{
		ID:           "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
		ServerID:     srv.ID,
		ServerName:   srv.Name,
		Kind:         "site",
		Target:       "site-1",
		TargetName:   "演示站点",
		Status:       "scheduled",
		Actor:        actor.Username,
		ActorID:      actor.ID,
		Created:      past.Add(-10 * time.Minute),
		ScheduledFor: &past,
		BackupPath:   remoteDir,
		ReleasePlan: &ScheduledReleasePlan{
			ServerDigest:    releaseServerDigest(srv),
			RemoteScheduled: true,
			RemoteScheduler: "systemd",
			RemoteDir:       remoteDir,
			RemoteUnit:      "autoship-sched-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
		},
		Events: []Event{{At: past.Add(-10 * time.Minute), Message: "已预置到目标服务器（systemd）"}},
	}
	a.store.mu.Lock()
	a.store.state.Tasks = append(a.store.state.Tasks, task)
	if err := a.store.saveLocked(); err != nil {
		a.store.mu.Unlock()
		t.Fatalf("保存测试任务失败：%v", err)
	}
	a.store.mu.Unlock()

	startedAt := past.Add(2 * time.Second).Format(time.RFC3339Nano)
	finishedAt := past.Add(15 * time.Second).Format(time.RFC3339Nano)
	a.remoteScheduleRunner = func(ctx context.Context, s Server, action string, req map[string]any) (remoteScheduleResult, error) {
		if action != "sync" {
			t.Fatalf("期望调用 sync，实际：%s", action)
		}
		return remoteScheduleResult{
			OK:         true,
			Status:     "succeeded",
			StartedAt:  startedAt,
			FinishedAt: finishedAt,
			BackupPath: remoteDir,
			Events: []remoteScheduleEvent{
				{At: startedAt, Message: "远端定时任务已到点，开始离线执行发布"},
				{At: finishedAt, Message: "发布成功，旧版本备份已保留"},
			},
		}, nil
	}

	req := httptest.NewRequest(http.MethodPost, "/api/tasks/"+task.ID+"/sync-remote", bytes.NewReader([]byte(`{}`)))
	req.Header.Set("X-AutoShip-Request", "1")
	req.Header.Set("X-AutoShip-Local-Token", token)
	rec := httptest.NewRecorder()
	a.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("期望同步接口返回 200，实际 %d，正文：%s", rec.Code, rec.Body.String())
	}

	var resp Task
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析同步响应失败：%v", err)
	}
	if resp.Status != "succeeded" || resp.BackupPath != remoteDir || resp.Finished == nil {
		t.Fatalf("同步结果字段不完整：%+v", resp)
	}
	if resp.ReleasePlan == nil || !resp.ReleasePlan.RemoteScheduled || resp.ReleasePlan.RemoteScheduler != "systemd" {
		t.Fatalf("响应应保留远端调度摘要信息：%+v", resp.ReleasePlan)
	}
	if resp.ReleasePlan.ServerDigest != "" || resp.ReleasePlan.RemoteDir != "" {
		t.Fatalf("响应不应泄露内部 ServerDigest 或 RemoteDir：%+v", resp.ReleasePlan)
	}
	if len(resp.Events) != 3 {
		t.Fatalf("期望合并后共 3 条事件日志，实际 %d 条：%+v", len(resp.Events), resp.Events)
	}

	// 验证独立事件日志文件 task-events/<id>.jsonl 与 state.json 持久化完整。
	saved, err := a.task(task.ID)
	if err != nil {
		t.Fatalf("重新读取任务失败：%v", err)
	}
	if saved.Status != "succeeded" || saved.BackupPath != remoteDir || len(saved.Events) != 3 {
		t.Fatalf("持久化任务不完整：status=%s backup=%s events=%d", saved.Status, saved.BackupPath, len(saved.Events))
	}
}

func TestRemoteScheduleRescheduleCancelAndConflictSync(t *testing.T) {
	const token = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
	a, actor, srv := setupLocalScheduleTestApp(t, token)

	future := time.Now().Add(20 * time.Minute).UTC()
	remoteDir := "/var/backups/autoship/" + srv.ID + "/cccccccccccccccccccccccccccccccc"
	task := Task{
		ID:           "cccccccccccccccccccccccccccccccc",
		ServerID:     srv.ID,
		ServerName:   srv.Name,
		Kind:         "jar",
		Target:       "app-api",
		TargetName:   "app-api",
		Status:       "scheduled",
		Actor:        actor.Username,
		ActorID:      actor.ID,
		Created:      time.Now(),
		ScheduledFor: &future,
		BackupPath:   remoteDir,
		ReleasePlan: &ScheduledReleasePlan{
			ServerDigest:    releaseServerDigest(srv),
			RemoteScheduled: true,
			RemoteScheduler: "at",
			RemoteDir:       remoteDir,
			RemoteUnit:      "at-12",
		},
		Events: []Event{{At: time.Now(), Message: "已预置到目标服务器（at）"}},
	}
	a.store.mu.Lock()
	a.store.state.Tasks = append(a.store.state.Tasks, task)
	_ = a.store.saveLocked()
	a.store.mu.Unlock()

	// 1. 改期成功
	a.remoteScheduleRunner = func(ctx context.Context, s Server, action string, req map[string]any) (remoteScheduleResult, error) {
		if action == "reschedule" {
			return remoteScheduleResult{OK: true, Scheduler: "at", UnitName: "at-13", RemoteDir: remoteDir}, nil
		}
		t.Fatalf("意外动作：%s", action)
		return remoteScheduleResult{}, nil
	}
	newTime := time.Now().Add(45 * time.Minute).UTC().Truncate(time.Second)
	body, _ := json.Marshal(map[string]any{"scheduledFor": newTime})
	req := httptest.NewRequest(http.MethodPost, "/api/tasks/"+task.ID+"/schedule", bytes.NewReader(body))
	req.Header.Set("X-AutoShip-Request", "1")
	req.Header.Set("X-AutoShip-Local-Token", token)
	rec := httptest.NewRecorder()
	a.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("改期期望 200，实际 %d，正文：%s", rec.Code, rec.Body.String())
	}
	updated, _ := a.task(task.ID)
	if updated.ReleasePlan.RemoteUnit != "at-13" || !updated.ScheduledFor.Equal(newTime) {
		t.Fatalf("改期后未更新本地计划：unit=%s time=%v", updated.ReleasePlan.RemoteUnit, updated.ScheduledFor)
	}

	// 2. 取消时远端已开始/已完成（conflict=true）应返回 409 并自动触发 sync
	syncCalled := false
	a.remoteScheduleRunner = func(ctx context.Context, s Server, action string, req map[string]any) (remoteScheduleResult, error) {
		if action == "cancel" {
			return remoteScheduleResult{OK: false, Conflict: true, Error: "任务已开始执行"}, nil
		}
		if action == "sync" {
			syncCalled = true
			return remoteScheduleResult{
				OK:         true,
				Status:     "succeeded",
				FinishedAt: time.Now().UTC().Format(time.RFC3339),
				BackupPath: remoteDir,
				Events:     []remoteScheduleEvent{{At: time.Now().UTC().Format(time.RFC3339), Message: "发布成功"}},
			}, nil
		}
		return remoteScheduleResult{}, nil
	}
	cancelBody, _ := json.Marshal(map[string]any{"cancel": true})
	req = httptest.NewRequest(http.MethodPost, "/api/tasks/"+task.ID+"/schedule", bytes.NewReader(cancelBody))
	req.Header.Set("X-AutoShip-Request", "1")
	req.Header.Set("X-AutoShip-Local-Token", token)
	rec = httptest.NewRecorder()
	a.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusConflict {
		t.Fatalf("远端冲突取消期望 409，实际 %d，正文：%s", rec.Code, rec.Body.String())
	}
	if !syncCalled {
		t.Fatal("远端返回冲突后应自动触发一次 sync")
	}
	finalTask, _ := a.task(task.ID)
	if finalTask.Status != "succeeded" {
		t.Fatalf("冲突自动同步后任务状态期望 succeeded，实际：%s", finalTask.Status)
	}
}

func TestRemoteTeamModeScheduleUnaffected(t *testing.T) {
	// 普通远程团队模式（无 AUTOSHIP_LOCAL_TOKEN，如飞牛部署）必须 100% 保持原行为。
	a, actor, srv := setupLocalScheduleTestApp(t, "")
	future := time.Now().Add(10 * time.Minute)
	if a.shouldUseRemoteSchedule("site", &future, false) {
		t.Fatal("普通远程团队模式不应启用远端离线定时发布")
	}
	if a.shouldUseRemoteSchedule("jar", &future, false) {
		t.Fatal("普通远程团队模式 JAR 不应启用远端离线定时发布")
	}

	// 验证普通模式下逾期超 24 小时的定时任务仍由 dispatchScheduledReleases 本地处理为 expired。
	expiredTime := time.Now().Add(-25 * time.Hour)
	task := Task{
		ID:           "dddddddddddddddddddddddddddddddd",
		ServerID:     srv.ID,
		ServerName:   srv.Name,
		Kind:         "site",
		Target:       "site-1",
		TargetName:   "旧模式站点",
		Status:       "scheduled",
		Actor:        actor.Username,
		ActorID:      actor.ID,
		Created:      expiredTime.Add(-1 * time.Hour),
		ScheduledFor: &expiredTime,
		ReleasePlan: &ScheduledReleasePlan{
			ServerDigest: releaseServerDigest(srv),
		},
		Events: []Event{{At: expiredTime.Add(-1 * time.Hour), Message: "已保存定时发布"}},
	}
	a.store.mu.Lock()
	a.store.state.Tasks = append(a.store.state.Tasks, task)
	_ = a.store.saveLocked()
	a.store.mu.Unlock()

	a.dispatchScheduledReleases()

	got, err := a.task(task.ID)
	if err != nil {
		t.Fatalf("读取普通模式任务失败：%v", err)
	}
	if got.Status != "expired" {
		t.Fatalf("普通远程团队模式逾期任务期望被本地调度器标记为 expired，实际：%s", got.Status)
	}
}
