// 作者：Lethe；创建日期：2026-12-14。
package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"path/filepath"
	"strings"
	"time"

	"autoship/internal/transport"
	"golang.org/x/crypto/ssh"
)

const (
	remoteSyncBaseInterval = 20 * time.Second
	remoteSyncMaxBackoff   = 5 * time.Minute
)

type remoteScheduleEvent struct {
	At      string `json:"at"`
	Message string `json:"message"`
}

type remoteScheduleResult struct {
	OK             bool                  `json:"ok"`
	Conflict       bool                  `json:"conflict"`
	Error          string                `json:"error"`
	Scheduler      string                `json:"scheduler"`
	UnitName       string                `json:"unitName"`
	RemoteDir      string                `json:"remoteDir"`
	TriggerAt      string                `json:"triggerAt"`
	Cancelled      bool                  `json:"cancelled"`
	AlreadyRemoved bool                  `json:"alreadyRemoved"`
	Status         string                `json:"status"`
	Events         []remoteScheduleEvent `json:"events"`
	StartedAt      string                `json:"startedAt"`
	FinishedAt     string                `json:"finishedAt"`
	BackupPath     string                `json:"backupPath"`
	TimerActive    bool                  `json:"timerActive"`
}

type remoteSyncBackoff struct {
	nextAt   time.Time
	failures int
}

func isRemoteScheduledTask(t Task) bool {
	return t.ReleasePlan != nil && t.ReleasePlan.RemoteScheduled
}

func isRemoteTerminalStatus(status string) bool {
	switch status {
	case "succeeded", "failed", "rolled_back", "interrupted", "cancelled", "expired":
		return true
	default:
		return false
	}
}

func parseRemoteScheduleOutput(text string) (remoteScheduleResult, error) {
	var out remoteScheduleResult
	trimmed := strings.TrimSpace(text)
	if trimmed == "" {
		return out, errors.New("远端调度脚本未返回结果")
	}
	if err := json.Unmarshal([]byte(trimmed), &out); err == nil {
		return out, nil
	}
	// 若远端登录环境附带提示文本，取最后一行 JSON 解析。
	lines := strings.Split(trimmed, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if strings.HasPrefix(line, "{") && strings.HasSuffix(line, "}") {
			if err := json.Unmarshal([]byte(line), &out); err == nil {
				return out, nil
			}
		}
	}
	return out, errors.New("无法解析远端调度脚本返回结果")
}

func (a *App) runRemoteScheduleWithClient(ctx context.Context, client *ssh.Client, action string, req map[string]any) (remoteScheduleResult, error) {
	body := map[string]any{"action": action}
	for k, v := range req {
		body[k] = v
	}
	text, err := transport.Run(ctx, client, remoteCommand("remote_schedule.py"), payload(body), nil)
	if err != nil {
		if parsed, parseErr := parseRemoteScheduleOutput(text); parseErr == nil && (parsed.Error != "" || parsed.Conflict) {
			return parsed, nil
		}
		return remoteScheduleResult{}, err
	}
	return parseRemoteScheduleOutput(text)
}

func (a *App) runRemoteSchedule(ctx context.Context, s Server, action string, req map[string]any) (remoteScheduleResult, error) {
	if a.remoteScheduleRunner != nil {
		return a.remoteScheduleRunner(ctx, s, action, req)
	}
	client, _, err := a.connect(ctx, s)
	if err != nil {
		return remoteScheduleResult{}, errors.New("SSH 连接失败，无法访问目标服务器")
	}
	defer client.Close()
	return a.runRemoteScheduleWithClient(ctx, client, action, req)
}

func (a *App) shouldUseRemoteSchedule(inKind string, scheduledFor *time.Time, hasDatabase bool) bool {
	if a.localToken == "" || scheduledFor == nil || hasDatabase {
		return false
	}
	return inKind == "site" || inKind == "jar"
}

// stageRemoteScheduledRelease 在本机直连模式下提前上传安装包并在目标服务器注册一次性定时器。
// 若任一步骤失败，自动清理远端临时目录，不留脏任务。
func (a *App) stageRemoteScheduledRelease(ctx context.Context, s Server, t *Task, artifact Artifact, d Discovery, site *Site, container *Container, scheduledFor time.Time) error {
	backup := s.BackupDir
	if backup == "" && len(d.Backups) > 0 {
		backup = d.Backups[0].Path
	}
	if backup == "" {
		return errors.New("没有可用的远端备份目录")
	}
	paths := []string{}
	for _, x := range d.Sites {
		if x.Valid {
			paths = append(paths, x.RealPath)
		}
	}
	var reuse *jarReuseCandidate
	if t.ReuseTaskID != "" {
		if container == nil {
			return errors.New("只有容器 JAR 发布支持复用远端包")
		}
		rows, reuseErr := a.jarReuseCandidates(s.ID, jarReuseItem{Target: t.Target, ArtifactID: artifact.ID, ExpectedContainerID: container.ID}, t.ReuseTaskID)
		if reuseErr != nil || len(rows) != 1 {
			return errors.New("复用来源记录已失效，请重新检查")
		}
		reuse = &rows[0]
	}
	required := artifact.Size + artifact.Expanded + (64 << 20)
	if artifact.Kind == "jar" {
		required = artifact.Size + (64 << 20)
	}
	if reuse != nil {
		required = 64 << 20
	}

	stageCtx, cancel := context.WithTimeout(ctx, 30*time.Minute)
	defer cancel()
	client, _, err := a.connect(stageCtx, s)
	if err != nil {
		return errors.New("SSH 连接失败，无法预置远端定时发布")
	}
	defer client.Close()

	prep := map[string]any{"backupDir": backup, "serverId": s.ID, "taskId": t.ID, "sitePaths": paths, "required": required}
	text, err := transport.Run(stageCtx, client, remoteCommand("prepare.py"), payload(prep), nil)
	if err != nil {
		return errors.New("远端备份目录检查或创建失败，未预置定时发布")
	}
	dir := strings.TrimSpace(text)
	if !strings.HasPrefix(dir, strings.TrimRight(backup, "/")+"/") {
		return errors.New("远端备份目录路径异常，已中止预置")
	}

	staged := false
	defer func() {
		if !staged {
			cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cleanCancel()
			_, _ = a.runRemoteScheduleWithClient(cleanCtx, client, "cancel", map[string]any{
				"directory": dir,
				"taskId":    t.ID,
			})
		}
	}()

	if reuse != nil {
		if _, err = transport.Run(stageCtx, client, remoteCommand("jar_reuse.py"), payload(map[string]any{"action": "reuse", "candidate": reuse, "directory": dir, "newTaskId": t.ID}), nil); err != nil {
			return errors.New("远端包复用或校验失败，未预置定时发布")
		}
	} else {
		if err = transport.UploadWithProgress(stageCtx, client, filepath.Join(a.store.dir, "uploads", artifact.ID), dir+"/artifact", nil); err != nil {
			return errors.New("安装包上传到目标服务器失败，未预置定时发布")
		}
	}

	params := map[string]any{
		"directory":   dir,
		"serverId":    s.ID,
		"taskId":      t.ID,
		"kind":        t.Kind,
		"sha256":      artifact.SHA256,
		"size":        artifact.Size,
		"expanded":    artifact.Expanded,
		"archiveRoot": artifact.Root,
	}
	if site != nil {
		params["logicalPath"] = site.Path
		params["realPath"] = site.RealPath
		params["allowedRoot"] = site.AllowedRoot
	}
	if container != nil {
		params["container"] = container
		params["jarPath"] = container.JarPath
		params["directoryMounts"] = t.DirectoryMounts
		params["uploadDir"] = t.UploadDir
	}

	res, err := a.runRemoteScheduleWithClient(stageCtx, client, "stage", map[string]any{
		"directory":     dir,
		"taskId":        t.ID,
		"triggerAt":     scheduledFor.UTC().Format(time.RFC3339),
		"plan":          params,
		"releaseBundle": bundledReleaseScript(),
	})
	if err != nil {
		return fmt.Errorf("远端定时任务预置失败：%v", err)
	}
	if !res.OK {
		if res.Error != "" {
			return errors.New(res.Error)
		}
		return errors.New("远端定时任务预置失败")
	}

	staged = true
	t.Status = "scheduled"
	t.ScheduledFor = &scheduledFor
	t.BackupPath = dir
	t.ReleasePlan = &ScheduledReleasePlan{
		ServerDigest:    releaseServerDigest(s),
		Site:            site,
		Container:       container,
		RemoteScheduled: true,
		RemoteScheduler: res.Scheduler,
		RemoteDir:       res.RemoteDir,
		RemoteUnit:      res.UnitName,
	}
	now := time.Now()
	t.Events = []Event{
		{
			At:      now,
			Message: fmt.Sprintf("已预置到目标服务器（%s），计划时间：%s；关闭桌面端或关机不影响准点执行", res.Scheduler, scheduledFor.Format(time.RFC3339)),
		},
	}
	if reuse != nil {
		t.Events = append(t.Events, Event{At: now, Message: "已复用远端安装包（来源任务：" + t.ReuseTaskID + "），备份位置：" + dir})
	} else {
		t.Events = append(t.Events, Event{At: now, Message: "安装包已提前上传至目标服务器，备份位置：" + dir})
	}
	return nil
}

func (a *App) cancelStagedRemoteBestEffort(s Server, dir, taskID string) {
	if dir == "" || taskID == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	_, _ = a.runRemoteSchedule(ctx, s, "cancel", map[string]any{
		"directory": dir,
		"taskId":    taskID,
	})
}

func parseRemoteTimestamp(raw string, fallback time.Time) time.Time {
	if raw != "" {
		if parsed, err := time.Parse(time.RFC3339Nano, raw); err == nil {
			return parsed
		}
		if parsed, err := time.Parse(time.RFC3339, raw); err == nil {
			return parsed
		}
	}
	return fallback
}

func mergeRemoteEvents(existing []Event, remote []remoteScheduleEvent) []Event {
	merged := append([]Event(nil), existing...)
	seen := make(map[string]bool, len(merged))
	for _, ev := range merged {
		seen[ev.At.UTC().Format(time.RFC3339Nano)+"|"+ev.Message] = true
	}
	now := time.Now()
	for _, ev := range remote {
		msg := strings.TrimSpace(ev.Message)
		if msg == "" {
			continue
		}
		at := parseRemoteTimestamp(ev.At, now)
		key := at.UTC().Format(time.RFC3339Nano) + "|" + msg
		if seen[key] {
			continue
		}
		seen[key] = true
		merged = append(merged, Event{At: at, Message: msg})
	}
	if len(merged) > maxTaskEvents {
		merged = merged[len(merged)-maxTaskEvents:]
	}
	return merged
}

// syncRemoteScheduledTask 从目标服务器只读拉取离线定时任务的日志与结果并回填到本地存储。
func (a *App) syncRemoteScheduledTask(ctx context.Context, taskID string) (Task, error) {
	t, err := a.task(taskID)
	if err != nil {
		return Task{}, err
	}
	if !isRemoteScheduledTask(t) {
		return Task{}, errors.New("该任务不是远端离线定时发布")
	}
	if isRemoteTerminalStatus(t.Status) && t.ReleasePlan.RemoteSyncedAt != nil {
		return t, nil
	}
	s, err := a.store.server(t.ServerID)
	if err != nil {
		return t, err
	}
	syncCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	res, runErr := a.runRemoteSchedule(syncCtx, s, "sync", map[string]any{
		"directory": t.ReleasePlan.RemoteDir,
		"taskId":    t.ID,
	})
	if runErr != nil {
		_ = a.updateTask(t.ID, func(x *Task) {
			if x.ReleasePlan != nil {
				plan := *x.ReleasePlan
				plan.RemoteSyncError = runErr.Error()
				x.ReleasePlan = &plan
			}
		})
		return t, runErr
	}
	if !res.OK {
		msg := res.Error
		if msg == "" {
			msg = "远端状态同步失败"
		}
		_ = a.updateTask(t.ID, func(x *Task) {
			if x.ReleasePlan != nil {
				plan := *x.ReleasePlan
				plan.RemoteSyncError = msg
				x.ReleasePlan = &plan
			}
		})
		return t, errors.New(msg)
	}

	now := time.Now()
	var updated Task
	becameTerminal := false
	err = a.updateTask(t.ID, func(x *Task) {
		prevStatus := x.Status
		if x.ReleasePlan != nil {
			plan := *x.ReleasePlan
			syncedAt := now
			plan.RemoteSyncedAt = &syncedAt
			plan.RemoteSyncError = ""
			x.ReleasePlan = &plan
		}
		x.Events = mergeRemoteEvents(x.Events, res.Events)
		if res.BackupPath != "" {
			x.BackupPath = res.BackupPath
		}
		if res.StartedAt != "" && x.Started == nil {
			started := parseRemoteTimestamp(res.StartedAt, now)
			x.Started = &started
		}
		switch res.Status {
		case "scheduled":
			if !isRemoteTerminalStatus(x.Status) {
				x.Status = "scheduled"
			}
		case "running":
			if !isRemoteTerminalStatus(x.Status) {
				x.Status = "running"
			}
		case "succeeded", "failed", "rolled_back":
			x.Status = res.Status
			if x.Finished == nil {
				finished := parseRemoteTimestamp(res.FinishedAt, now)
				x.Finished = &finished
			}
		case "needs_reconcile", "interrupted":
			x.Status = "interrupted"
			if x.Finished == nil {
				finished := parseRemoteTimestamp(res.FinishedAt, now)
				x.Finished = &finished
			}
			if res.Error != "" {
				note := "远端状态待人工核对：" + res.Error
				if len(x.Events) == 0 || x.Events[len(x.Events)-1].Message != note {
					x.Events = append(x.Events, Event{At: now, Message: note})
				}
			}
		}
		becameTerminal = !isRemoteTerminalStatus(prevStatus) && isRemoteTerminalStatus(x.Status)
		updated = *x
	})
	if err != nil {
		return t, err
	}
	if becameTerminal {
		channels := a.notificationSnapshot()
		if len(channels) > 0 {
			go a.notifyTask(updated, channels)
		}
	}
	return updated, nil
}

// pollRemoteScheduledTasks 后台巡检已到点且尚未同步终态的远端离线定时任务，断网时指数退避不刷屏。
func (a *App) pollRemoteScheduledTasks(ctx context.Context) {
	now := time.Now()
	a.store.mu.RLock()
	candidates := []string{}
	for _, t := range a.store.state.Tasks {
		if isRemoteScheduledTask(t) && t.ScheduledFor != nil && !t.ScheduledFor.After(now) && !isRemoteTerminalStatus(t.Status) {
			candidates = append(candidates, t.ID)
		}
	}
	a.store.mu.RUnlock()
	if len(candidates) == 0 {
		return
	}

	for _, id := range candidates {
		if ctx.Err() != nil {
			return
		}
		a.mu.Lock()
		if a.remoteSyncState == nil {
			a.remoteSyncState = map[string]remoteSyncBackoff{}
		}
		state := a.remoteSyncState[id]
		if !state.nextAt.IsZero() && now.Before(state.nextAt) {
			a.mu.Unlock()
			continue
		}
		a.mu.Unlock()

		updated, err := a.syncRemoteScheduledTask(ctx, id)
		a.mu.Lock()
		if err != nil {
			failures := state.failures + 1
			delay := remoteSyncBaseInterval << min(failures-1, 4)
			if delay > remoteSyncMaxBackoff {
				delay = remoteSyncMaxBackoff
			}
			a.remoteSyncState[id] = remoteSyncBackoff{
				nextAt:   time.Now().Add(delay),
				failures: failures,
			}
			if failures == 1 {
				log.Printf("远端定时任务 %s 同步失败，将在 %s 后重试：%v", id, delay, err)
			}
		} else if isRemoteTerminalStatus(updated.Status) {
			delete(a.remoteSyncState, id)
		} else {
			a.remoteSyncState[id] = remoteSyncBackoff{
				nextAt:   time.Now().Add(remoteSyncBaseInterval),
				failures: 0,
			}
		}
		a.mu.Unlock()
	}
}

func (a *App) syncRemoteTaskHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	id := r.PathValue("id")
	t, err := a.task(id)
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	if !isRemoteScheduledTask(t) {
		fail(w, 400, "该任务不是远端离线定时发布")
		return
	}
	updated, err := a.syncRemoteScheduledTask(r.Context(), id)
	if err != nil {
		fail(w, 502, "同步远端结果失败："+err.Error())
		return
	}
	writeJSON(w, 200, cloneTaskResponse(updated))
}
