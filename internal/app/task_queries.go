// 作者：Lethe；创建日期：2026-11-30。
package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"strings"
)

func legacyCancelledTask(t Task) bool {
	return t.Kind == "jar" && t.Status == "failed" && ((t.LogSummary != nil && t.LogSummary.LegacyCancelled) || (len(t.Events) > 0 && t.Events[len(t.Events)-1].Message == "前序容器未成功，已停止本次批量发布；此容器未执行发布"))
}

// 兼容旧版后置失败、计划失效及批量取消的记录。
func releaseStatus(t Task) string {
	if legacyCancelledTask(t) {
		return "cancelled"
	}
	if t.Status == "succeeded" && isReleaseTask(t) && t.Database != nil && t.Database.Phase != "before" && (taskDatabaseFailed(t) || t.Database.Status == "skipped") {
		return "partial"
	}
	if t.Status == "failed" && t.ScheduledFor != nil && t.Started == nil {
		var last string
		if t.LogSummary != nil {
			last = t.LogSummary.Last.Message
		}
		if n := len(t.Events); n > 0 {
			last = t.Events[n-1].Message
		}
		if strings.Contains(last, "定时发布未执行：") {
			return "expired"
		}
	}
	return t.Status
}

// cloneTaskResponse 复制可变数据，响应编码和慢客户端写入均可在存储锁外执行。
func cloneTaskResponse(t Task) Task {
	t.Status = releaseStatus(t)
	if t.ReleasePlan != nil && t.ReleasePlan.RemoteScheduled {
		plan := &ScheduledReleasePlan{
			RemoteScheduled: true,
			RemoteScheduler: t.ReleasePlan.RemoteScheduler,
			RemoteSyncError: t.ReleasePlan.RemoteSyncError,
		}
		if t.ReleasePlan.RemoteSyncedAt != nil {
			syncedAt := *t.ReleasePlan.RemoteSyncedAt
			plan.RemoteSyncedAt = &syncedAt
		}
		t.ReleasePlan = plan
	} else {
		t.ReleasePlan = nil
	}
	t.RequestDigest = ""
	t.Events = append([]Event{}, t.Events...)
	t.DirectoryMounts = append([]DirectoryMount(nil), t.DirectoryMounts...)
	if t.Transfer != nil {
		value := *t.Transfer
		t.Transfer = &value
	}
	if t.LogSummary != nil {
		value := *t.LogSummary
		t.LogSummary = &value
	}
	if t.Database != nil {
		value := *t.Database
		value.Tables = append([]sqlTableRef(nil), value.Tables...)
		value.Backups = append([]ReleaseDatabaseBackup(nil), value.Backups...)
		t.Database = &value
	}
	return t
}

func (a *App) taskDetailHTTP(w http.ResponseWriter, r *http.Request) {
	t, err := a.task(r.PathValue("id"))
	if err != nil {
		fail(w, 404, "读取任务日志失败或任务不存在")
		return
	}
	a.store.mu.Lock()
	t = cloneTaskResponse(t)
	fallback := t.ActorName
	if fallback == "" {
		fallback = t.Actor
	}
	t.ActorName = a.actorDisplayLocked(t.ActorID, fallback)
	if t.Kind == "site" {
		t.SiteNote = a.store.state.SiteNotes[t.ServerID][t.Target]
	}
	a.store.mu.Unlock()
	writeConditionalJSON(w, r, t)
}

// writeConditionalJSON 在权限检查后比较响应摘要，不变的数据不再传输、解析或替换界面引用。
func writeConditionalJSON(w http.ResponseWriter, r *http.Request, value any) {
	data, err := json.Marshal(value)
	if err != nil {
		fail(w, 500, "响应编码失败")
		return
	}
	sum := sha256.Sum256(data)
	etag := `"` + hex.EncodeToString(sum[:]) + `"`
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("Vary", "Cookie")
	w.Header().Set("ETag", etag)
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write(data)
}

func writeTaskList(w http.ResponseWriter, r *http.Request, out []Task) {
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Created.Equal(out[j].Created) {
			return out[i].ID > out[j].ID
		}
		return out[i].Created.After(out[j].Created)
	})
	server, query := r.URL.Query().Get("serverId"), strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	filtered := make([]Task, 0, len(out))
	for _, task := range out {
		if server != "" && task.ServerID != server {
			continue
		}
		if query != "" && !strings.Contains(strings.ToLower(task.TargetName+task.ServerName+task.Actor+task.ActorName), query) {
			continue
		}
		filtered = append(filtered, task)
	}
	if r.URL.Query().Get("overview") == "1" {
		writeReleaseOverview(w, r, filtered)
		return
	}
	if rawPage := r.URL.Query().Get("page"); rawPage != "" {
		page, e1 := strconv.Atoi(rawPage)
		size, e2 := strconv.Atoi(r.URL.Query().Get("pageSize"))
		if e1 != nil || e2 != nil || page < 1 || size < 1 || size > 100 {
			fail(w, 400, "任务分页参数无效，每页最多 100 条")
			return
		}
		total := len(filtered)
		page = min(page, max(1, (total+size-1)/size))
		start := min(total, (page-1)*size)
		writeConditionalJSON(w, r, struct {
			Items    []Task `json:"items"`    // 当前页任务摘要
			Total    int    `json:"total"`    // 授权且符合筛选条件的任务总数
			Page     int    `json:"page"`     // 实际页码
			PageSize int    `json:"pageSize"` // 每页条数
		}{filtered[start:min(total, start+size)], total, page, size})
		return
	}
	if rawLimit := r.URL.Query().Get("limit"); rawLimit != "" {
		limit, err := strconv.Atoi(rawLimit)
		if err != nil || limit < 1 || limit > 100 {
			fail(w, 400, "最近任务条数需在 1 到 100 之间")
			return
		}
		recent := make([]Task, 0, min(limit, len(filtered)))
		completed := 0
		for _, task := range filtered {
			// 活动与待核对任务始终返回，不能因历史分页放松发布互斥。
			if activeStatus(task.Status) || task.Status == "scheduled" {
				recent = append(recent, task)
			} else if completed < limit {
				recent = append(recent, task)
				completed++
			}
		}
		filtered = recent
	}
	writeConditionalJSON(w, r, filtered)
}
