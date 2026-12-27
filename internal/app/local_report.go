// 作者：Lethe；创建日期：2026-12-14。
// 本机直连加速任务轻量回传接口：将本机执行的发布任务元信息与步骤日志幂等归档至远程统一账本。
package app

import (
	"net/http"
	"strings"
	"time"
)

func localReportPermission(kind string) (string, bool) {
	switch kind {
	case "site":
		return "site.release", true
	case "jar", "compose":
		return "container.release", true
	case "container":
		return "container.control", true
	case "rollback":
		return "backup.restore", true
	case "script":
		return "script.execute", true
	case "cleanup":
		return "container.cleanup", true
	case "env_install":
		return "server.env.install", true
	default:
		return "", false
	}
}

func (a *App) reportLocalTaskHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Task   Task    `json:"task"`
		Events []Event `json:"events,omitempty"`
	}
	if !decodeLimit(w, r, &in, 4<<20) {
		return
	}
	task := in.Task
	task.ID = strings.TrimSpace(task.ID)
	task.ServerID = strings.TrimSpace(task.ServerID)
	task.Kind = strings.TrimSpace(task.Kind)
	// 本机回传仅归档应用操作，不能注入数据库执行计划。
	if task.Database != nil {
		fail(w, http.StatusBadRequest, "本机回传不接受数据库执行计划")
		return
	}
	if task.ID == "" || !taskEventIDPattern.MatchString(task.ID) {
		fail(w, http.StatusBadRequest, "任务编号格式无效")
		return
	}
	if task.ServerID == "" {
		fail(w, http.StatusBadRequest, "任务缺少所属服务器编号")
		return
	}
	perm, validKind := localReportPermission(task.Kind)
	if !validKind {
		fail(w, http.StatusBadRequest, "不支持上报该类型的任务")
		return
	}
	server, err := a.store.server(task.ServerID)
	if err != nil {
		fail(w, http.StatusNotFound, "目标服务器不存在")
		return
	}
	if !a.canServerReq(r, u, perm, server.ID) {
		fail(w, http.StatusForbidden, "当前账号没有该服务器的发布或操作权限")
		return
	}

	// 强制绑定为当前登录用户，防止伪造操作人。
	task.WorkspaceID = server.WorkspaceID
	if task.WorkspaceID == "" && !isCloudMode() {
		task.WorkspaceID = "ws_default"
	}
	actorName := strings.TrimSpace(u.Name)
	if actorName == "" {
		actorName = u.Username
	}
	task.Actor = u.Username
	task.ActorID = u.ID
	task.ActorName = actorName
	if strings.TrimSpace(task.ServerName) == "" {
		task.ServerName = server.Name
	}
	if task.Created.IsZero() {
		task.Created = time.Now()
	}
	if strings.TrimSpace(task.Status) == "" {
		task.Status = "running"
	}
	switch task.Status {
	case "queued", "scheduled", "running", "succeeded", "failed", "partial", "rolled_back", "interrupted", "cancelled", "expired", "restored":
	default:
		fail(w, http.StatusBadRequest, "任务状态无效")
		return
	}
	// 剔除执行配置与请求摘要，回传记录永远不能由中心调度器重新执行。
	task = cloneTaskResponse(task)
	task.LocalReported = true

	events := task.Events
	if len(in.Events) > 0 {
		events = in.Events
	}
	if len(events) > maxTaskEvents {
		events = append([]Event(nil), events[len(events)-maxTaskEvents:]...)
	} else {
		events = append([]Event(nil), events...)
	}
	task.Events = events
	summarizeTaskLogs(&task)

	a.store.mu.Lock()
	defer a.store.mu.Unlock()

	foundIdx := -1
	for i := range a.store.state.Tasks {
		if a.store.state.Tasks[i].ID == task.ID {
			foundIdx = i
			break
		}
	}
	if foundIdx >= 0 {
		existing := a.store.state.Tasks[foundIdx]
		if !existing.LocalReported || existing.ActorID != u.ID || existing.ServerID != task.ServerID || existing.WorkspaceID != task.WorkspaceID {
			fail(w, http.StatusConflict, "只能更新本人创建的同一工作区本机回传任务")
			return
		}
		if existing.Kind != task.Kind || (task.Target != "" && existing.Target != task.Target) || (task.ArtifactID != "" && existing.ArtifactID != task.ArtifactID) || (task.OriginalTask != "" && existing.OriginalTask != task.OriginalTask) {
			fail(w, http.StatusConflict, "任务类型、目标或发布来源不能通过回传修改")
			return
		}
		task.Target, task.TargetName = existing.Target, existing.TargetName
		task.ArtifactID, task.OriginalTask = existing.ArtifactID, existing.OriginalTask
		// 保留首次记录的创建时间与操作人归属，仅更新执行状态、备份路径与最新步骤日志。
		if !existing.Created.IsZero() {
			task.Created = existing.Created
		}
		if existing.ActorID != "" {
			task.ActorID = existing.ActorID
			task.Actor = existing.Actor
			task.ActorName = existing.ActorName
		}
		if len(task.Events) == 0 && len(existing.Events) > 0 {
			task.Events = existing.Events
		}
		task.BackupDeletedAt = existing.BackupDeletedAt
		if task.BackupDeletedAt != nil {
			task.BackupPath = existing.BackupPath
		}
		if existing.Status != "queued" && existing.Status != "scheduled" && existing.Status != "running" && existing.Status != "interrupted" && task.Status != existing.Status {
			fail(w, http.StatusConflict, "已完成任务不能通过回传改变终态")
			return
		}
		summarizeTaskLogs(&task)
	}
	previousLen := len(a.store.state.Tasks)
	var previous Task
	if foundIdx >= 0 {
		previous = a.store.state.Tasks[foundIdx]
		a.store.state.Tasks[foundIdx] = task
	} else {
		a.store.state.Tasks = append(a.store.state.Tasks, task)
	}
	unloaded, hadUnloaded := a.store.unloadedEvents[task.ID]
	mark, hadMark := a.store.eventMarks[task.ID]
	delete(a.store.unloadedEvents, task.ID)
	delete(a.store.eventMarks, task.ID)
	if err := a.store.saveLocked(); err != nil {
		if foundIdx >= 0 {
			a.store.state.Tasks[foundIdx] = previous
		} else {
			a.store.state.Tasks = a.store.state.Tasks[:previousLen]
		}
		if hadUnloaded {
			a.store.unloadedEvents[task.ID] = unloaded
		} else {
			delete(a.store.unloadedEvents, task.ID)
		}
		if hadMark {
			a.store.eventMarks[task.ID] = mark
		} else {
			delete(a.store.eventMarks, task.ID)
		}
		fail(w, http.StatusInternalServerError, "归档本机任务记录失败")
		return
	}
	a.signalReleaseQueueLocked(task.ServerID)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"taskId": task.ID,
		"status": task.Status,
	})
}
