// 作者：Lethe；创建日期：2026-11-30。
package app

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"
)

// createDatabaseReleaseHTTP 复用联动发布的只读检查、脚本存储和备份执行，不创建容器任务。
func (a *App) createDatabaseReleaseHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		RequestID           string                `json:"requestId"`           // 同一次提交重试时保持不变，防止重复执行 SQL
		ScheduledFor        *time.Time            `json:"scheduledFor"`        // 带时区的计划执行时间
		Database            *releaseDatabaseInput `json:"database"`            // 已检查且经确认的数据库脚本与备份范围
		ProductionConfirmed bool                  `json:"productionConfirmed"` // 生产数据库的额外确认
	}
	if !decodeLimit(w, r, &in, 3*releaseScriptLimit) {
		return
	}
	if len(in.RequestID) < 16 || !taskEventIDPattern.MatchString(in.RequestID) || in.Database == nil {
		fail(w, 400, "提交编号或数据库变更内容无效")
		return
	}
	id := "dbsql_" + sha256Text(u.ID + ":" + in.RequestID)[:32]
	// 同一提交串行核对和保存，重复请求不覆盖已保存的脚本。
	release, err := a.acquireDatabase("schedule:"+id, "创建数据库定时发布")
	if err != nil {
		failError(w, err, 409)
		return
	}
	defer release()
	in.Database.Phase = "before"
	raw, _ := json.Marshal(in)
	digest := sha256Text(string(raw))
	a.store.mu.Lock()
	exists := false
	for _, saved := range a.store.state.Tasks {
		if saved.ID == id {
			exists = true
			break
		}
	}
	a.store.mu.Unlock()
	if exists {
		previous, err := a.task(id)
		if err != nil {
			fail(w, 500, "原任务日志暂不可读，请在任务列表核对，未重复创建")
			return
		}
		z, e := a.authzFor(r, u.ID)
		if e != nil || previous.Kind != "database" || previous.ActorID != u.ID || previous.Database == nil || !z.canDatabase("database.release", previous.Database.ConnectionID) {
			fail(w, 403, "无权访问此数据库发布任务")
			return
		}
		if previous.RequestDigest != digest {
			fail(w, 409, "此提交编号已使用，请重新创建发布")
			return
		}
		writeJSON(w, 202, cloneTaskResponse(previous))
		return
	}
	if in.ScheduledFor == nil {
		fail(w, 400, "请选择计划时间")
		return
	}
	if err = validateReleaseTime(in.ScheduledFor); err != nil {
		fail(w, 400, err.Error())
		return
	}
	// 独立任务没有应用前后阶段，统一在计划时间直接执行数据库步骤。
	in.Database.Phase = "before"
	rd, script, rollback, err := a.prepareReleaseDatabase(r.Context(), u, in.Database)
	if err != nil {
		failError(w, err, 400)
		return
	}
	if rd.Production && !in.ProductionConfirmed {
		fail(w, 400, "请单独确认生产数据库的定时变更")
		return
	}
	now := time.Now()
	t := Task{ID: id, WorkspaceID: requestWorkspaceID(r), Kind: "database", Target: rd.ConnectionID, TargetName: rd.ConnectionName + " · " + strings.TrimPrefix(rd.Database+" / "+rd.Schema, " / "),
		Actor: u.Username, ActorID: u.ID, Created: now, Status: "scheduled", ScheduledFor: in.ScheduledFor, Database: rd, RequestDigest: digest,
		Events: []Event{{At: now, Message: "已保存数据库定时发布，计划时间：" + in.ScheduledFor.Format(time.RFC3339) + "；关闭客户端不影响执行。开始前可以修改或取消；服务停机后 24 小时内补执行，超时自动失效。"}}}
	if err = a.store.writeReleaseScripts(t.ID, script, rollback); err != nil {
		a.store.removeReleaseScripts(t.ID)
		fail(w, 500, "保存 SQL 脚本失败，未创建任务")
		return
	}
	if err = a.reserve(t, ""); err != nil {
		a.store.removeReleaseScripts(t.ID)
		fail(w, 409, err.Error())
		return
	}
	writeJSON(w, 202, cloneTaskResponse(t))
}

func (a *App) listDatabaseReleasesHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil {
		fail(w, 500, "读取数据库发布权限失败")
		return
	}
	a.store.mu.RLock()
	out := []Task{}
	for _, t := range a.store.state.Tasks {
		if t.Kind != "database" || t.Database == nil || !z.canDatabase("database.release", t.Database.ConnectionID) {
			continue
		}
		// 列表只发送有限阶段摘要，完整执行日志在打开详情时读取。
		if t.LogSummary != nil {
			t.Events = t.LogSummary.Preview
		}
		t.ActorName = a.actorDisplayLocked(t.ActorID, t.Actor)
		out = append(out, cloneTaskResponse(t))
	}
	a.store.mu.RUnlock()
	writeTaskList(w, r, out)
}

// databaseReleaseScheduleHTTP 与执行激活共用任务锁，取消成功后调度器不能再启动该任务。
func (a *App) databaseReleaseScheduleHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	t, err := a.task(r.PathValue("id"))
	if err != nil {
		fail(w, 404, "任务不存在")
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil || (t.ActorID != u.ID && !z.Super) {
		fail(w, 403, "仅发起人或超级管理员可管理此计划")
		return
	}
	var in struct {
		ScheduledFor        *time.Time `json:"scheduledFor"`        // 修改后的绝对执行时间
		Cancel              bool       `json:"cancel"`              // 是否取消尚未执行的计划
		ProductionConfirmed bool       `json:"productionConfirmed"` // 改期时再次核对生产库
	}
	if !decode(w, r, &in) {
		return
	}
	if !in.Cancel {
		if in.ScheduledFor == nil {
			fail(w, 400, "请选择计划时间")
			return
		}
		if err = validateReleaseTime(in.ScheduledFor); err != nil {
			fail(w, 400, err.Error())
			return
		}
		if t.Database.Production && !in.ProductionConfirmed {
			fail(w, 400, "请确认生产数据库的新计划时间")
			return
		}
	}
	changed := false
	err = a.updateTask(t.ID, func(x *Task) {
		if x.Status != "scheduled" || x.Kind != "database" {
			return
		}
		changed = true
		now := time.Now()
		if in.Cancel {
			x.Status, x.Finished = "cancelled", &now
			d := *x.Database
			d.Status = "skipped"
			x.Database = &d
			x.Events = append(x.Events, Event{At: now, Message: u.Username + " 已取消数据库定时发布，未执行 SQL 或备份操作"})
		} else {
			x.ScheduledFor = in.ScheduledFor
			x.Events = append(x.Events, Event{At: now, Message: u.Username + " 修改数据库计划时间为：" + in.ScheduledFor.Format(time.RFC3339)})
		}
	})
	if err != nil {
		fail(w, 500, "保存数据库发布计划失败")
		return
	}
	if !changed {
		fail(w, 409, "任务已经开始或结束，不能改期或取消；已执行 SQL 不会因取消而回滚")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// activateDatabaseRelease 先持久化执行状态再启动；同连接上的任务串行，重启不重放执行中的 SQL。
func (a *App) activateDatabaseRelease(t Task) {
	if t.Database == nil || t.ScheduledFor == nil || t.ScheduledFor.After(time.Now()) {
		return
	}
	reason := ""
	if time.Since(*t.ScheduledFor) > 24*time.Hour {
		reason = "计划已逾期超过 24 小时，请重新创建"
	} else if _, _, err := a.releaseDatabaseForTask(t); err != nil {
		reason = err.Error()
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
	previous := a.store.state.Tasks[index]
	t = previous
	t.Events = append([]Event(nil), previous.Events...)
	now := time.Now()
	if reason != "" {
		t.Status, t.Finished = "expired", &now
		d := *t.Database
		d.Status, d.Error = "skipped", reason
		t.Database = &d
		t.Events = append(t.Events, Event{At: now, Message: "数据库定时发布未执行：" + reason})
	} else {
		t.Status, t.Started = "running", &now
		t.Events = append(t.Events, Event{At: now, Message: scheduleActivationMessage(t, now, "计划时间已到，开始核对数据库配置、授权和脚本摘要")})
	}
	a.store.state.Tasks[index] = t
	if err := a.store.saveLocked(); err != nil {
		a.store.state.Tasks[index] = previous
		a.store.mu.Unlock()
		return
	}
	a.store.mu.Unlock()
	if reason != "" {
		return
	}
	go func() {
		if err := a.runReleaseDatabase(t); err != nil {
			a.finish(t.ID, "failed", "数据库发布失败："+err.Error())
			return
		}
		a.finish(t.ID, "succeeded", "数据库定时发布完成")
	}()
}

// resolveDatabaseReleaseHTTP 只解除人工核对中的任务锁，不重试或重放任何 SQL。
func (a *App) resolveDatabaseReleaseHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Confirmed bool `json:"confirmed"`
	} // 已在线下核对数据库的实际状态
	if !decode(w, r, &in) {
		return
	}
	if !in.Confirmed {
		fail(w, 400, "请先人工核对数据库实际状态")
		return
	}
	t, err := a.task(r.PathValue("id"))
	if err != nil {
		fail(w, 404, "任务不存在")
		return
	}
	z, err := a.authzFor(r, u.ID)
	if err != nil || (t.ActorID != u.ID && !z.Super) {
		fail(w, 403, "仅发起人或超级管理员可结案")
		return
	}
	// 独立任务走数据库写权限，联动任务还需服务器结案权限和对应连接的发布权限。
	standalone := t.Kind == "database"
	if t.Database == nil || (standalone && !z.canDatabase("database.write", t.Database.ConnectionID)) ||
		(!standalone && (t.ServerID == "" || !z.canServer("task.resolve", t.ServerID) || !z.canDatabase("database.release", t.Database.ConnectionID))) {
		fail(w, 403, "无权核对该任务的数据库操作")
		return
	}
	changed := false
	err = a.updateTask(t.ID, func(x *Task) {
		d := x.Database
		if d != t.Database || x.Status == "running" || x.Status == "queued" || x.Status == "scheduled" ||
			d.Dropping || d.RestoreStatus == "running" || d.Status == "running" || d.Status == "backing_up" ||
			(!d.NeedsReview && !(standalone && x.Status == "interrupted")) {
			return
		}
		changed = true
		now := time.Now()
		if d.NeedsReview {
			next := *d
			next.NeedsReview = false
			next.Error = strings.TrimSuffix(d.Error, "，结果待人工核对，禁止重放") + "（已人工核对）"
			x.Database = &next
		}
		// 只有独立发布的中断需要结束任务，其他情况保留原发布结果与耗时。
		if standalone && x.Status == "interrupted" {
			x.Status = "failed"
			if x.Finished == nil {
				x.Finished = &now
			}
		}
		x.Events = append(x.Events, Event{At: now, Message: u.Username + " 已人工核对后结案；保留数据库未确认的执行记录，不重放 SQL"})
	})
	if err != nil {
		fail(w, 500, "保存核对结果失败")
		return
	}
	if !changed {
		fail(w, 409, "数据库操作未结束或已结案，请刷新核对")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// 独立数据库任务不依赖服务器范围，读写接口按数据库连接授权隔离。
func (a *App) databaseTaskScope(id, perm string, z *authz) bool {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	for _, t := range a.store.state.Tasks {
		if t.ID == id && t.Kind == "database" && t.Database != nil {
			return z.canDatabase(perm, t.Database.ConnectionID)
		}
	}
	return false
}
