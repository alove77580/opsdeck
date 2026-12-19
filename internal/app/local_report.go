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
	if isCloudMode() && task.Database != nil && !a.canDatabaseReq(r, u, "database.release", task.Database.ConnectionID) {
		fail(w, 404, "数据库连接不存在或无权访问")
		return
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
	task.RequestDigest = ""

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
		if existing.ServerID != task.ServerID {
			fail(w, http.StatusConflict, "任务编号已存在且归属其他服务器")
			return
		}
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
		summarizeTaskLogs(&task)
		a.store.state.Tasks[foundIdx] = task
		delete(a.store.unloadedEvents, task.ID)
		delete(a.store.eventMarks, task.ID)
	} else {
		a.store.state.Tasks = append(a.store.state.Tasks, task)
		delete(a.store.unloadedEvents, task.ID)
		delete(a.store.eventMarks, task.ID)
	}
	if err := a.store.saveLocked(); err != nil {
		fail(w, http.StatusInternalServerError, "归档本机任务记录失败")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"taskId": task.ID,
		"status": task.Status,
	})
}
