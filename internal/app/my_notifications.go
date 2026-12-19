// 作者：Lethe；创建日期：2026-10-28。
package app

import (
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
)

type NoticeState struct {
	Read   map[string]bool `json:"read"`   // 已读结果的唯一标识，任务后续结果变化时生成新标识
	Hidden map[string]bool `json:"hidden"` // 用户清空时已存在的通知标识，不影响后来完成的后台任务
}

type MyNotification struct {
	Key        string    `json:"key"`                  // 通知结果的稳定唯一标识
	Source     string    `json:"source"`               // task 发布及容器任务，ai 模型提问或连通性测试
	TaskID     string    `json:"taskId,omitempty"`     // 点击后打开的发布任务编号
	RecordID   string    `json:"recordId,omitempty"`   // 点击后打开的 AI 提问编号
	Title      string    `json:"title"`                // 通知标题
	Summary    string    `json:"summary"`              // 错误、回答或任务结果摘要
	Context    string    `json:"context"`              // 服务器或模型显示名称
	ActorName  string    `json:"actorName"`            // 姓名优先的操作人显示值
	Status     string    `json:"status"`               // 结果状态
	Created    time.Time `json:"created"`              // 本次结果的产生时间
	Read       bool      `json:"read"`                 // 当前账号是否已读
	ProjectID  string    `json:"projectId,omitempty"`  // 项目通知关联的项目
	WorkID     string    `json:"workId,omitempty"`     // 项目通知关联的工作项，失去访问权时为空
	Restricted bool      `json:"restricted,omitempty"` // 是否因权限变化隐藏了正文
}

var noticeErrorPattern = regexp.MustCompile(`(?i)error|failed|failure|forbidden|denied|exception|timeout|失败|错误|异常|超时|未完成|中断`)

func taskNoticeSummary(task Task) string {
	if len(task.Events) == 0 && task.LogSummary != nil {
		return task.LogSummary.Notice
	}
	last := "任务已结束，请查看详情"
	errors := []string{}
	for _, event := range task.Events {
		if strings.HasPrefix(event.Message, "推送通知") {
			continue
		}
		last = event.Message
		if noticeErrorPattern.MatchString(event.Message) {
			errors = append(errors, event.Message)
		}
	}
	if (task.Status == "failed" || task.Status == "rolled_back" || task.Status == "interrupted") && len(errors) > 0 {
		if len(errors) > 4 {
			errors = errors[len(errors)-4:]
		}
		last = strings.Join(errors, "\n")
	}
	if len([]rune(last)) > 1500 {
		last = string([]rune(last)[:1500]) + "…"
	}
	return last
}

// myNotificationsLocked 在存储锁内聚合本人的结果，管理员也不能在此看到别人的通知。
func (a *App) myNotificationsLocked(user User, workspaceIDs ...string) []MyNotification {
	state := a.store.state.NoticeStates[user.ID]
	out := []MyNotification{}
	for _, task := range a.store.state.Tasks {
		if isCloudMode() && (len(workspaceIDs) == 0 || !resourceBelongsToWorkspace(task.WorkspaceID, workspaceIDs[0])) {
			continue
		}
		if task.ActorID != user.ID || task.Status == "scheduled" || task.Status == "queued" || task.Status == "running" {
			continue
		}
		status := releaseStatus(task)
		at := task.Created
		if task.Finished != nil {
			at = *task.Finished
		}
		key := "task:" + task.ID + ":" + status + ":" + at.UTC().Format(time.RFC3339Nano)
		if state.Hidden[key] {
			continue
		}
		summary := taskNoticeSummary(task)
		fallback := task.ActorName
		if fallback == "" {
			fallback = task.Actor
		}
		out = append(out, MyNotification{Key: key, Source: "task", TaskID: task.ID, Title: task.TargetName, Summary: summary, Context: task.ServerName, ActorName: a.actorDisplayLocked(task.ActorID, fallback), Status: status, Created: at, Read: state.Read[key]})
	}
	for _, record := range a.store.state.AIRecords {
		if record.ActorID != user.ID || record.Status == "queued" || record.Status == "running" {
			continue
		}
		at := record.Created
		if record.Finished != nil {
			at = *record.Finished
		}
		key := "ai:" + record.ID + ":" + record.Status + ":" + at.UTC().Format(time.RFC3339Nano)
		if state.Hidden[key] {
			continue
		}
		title := "AI 排查结果"
		if record.Kind == "chat" {
			title = "AI 会话回复"
		}
		if record.Kind == "test" {
			title = "AI 连通性测试"
		}
		summary := record.Answer
		if record.Error != "" {
			summary = record.Error
		}
		summary = strings.TrimSpace(summary)
		if len([]rune(summary)) > 500 {
			summary = string([]rune(summary)[:500]) + "…"
		}
		fallback := record.ActorName
		if fallback == "" {
			fallback = record.Actor
		}
		out = append(out, MyNotification{Key: key, Source: "ai", RecordID: record.ID, TaskID: record.TaskID, Title: title, Summary: summary, Context: record.ProviderName + " · " + record.Model, ActorName: a.actorDisplayLocked(record.ActorID, fallback), Status: record.Status, Created: at, Read: state.Read[key]})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Created.Equal(out[j].Created) {
			return out[i].Key > out[j].Key
		}
		return out[i].Created.After(out[j].Created)
	})
	return out
}

func (a *App) listMyNotifications(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	writeConditionalJSON(w, r, a.allMyNotifications(r, u))
}

// allMyNotifications 合并原有发布、AI 结果与新的站内项目通知，按时间倒序。
func (a *App) allMyNotifications(r *http.Request, u User) []MyNotification {
	inbox := a.inboxNotifications(r.Context(), u)
	a.store.mu.Lock()
	out := a.myNotificationsLocked(u, requestWorkspaceID(r))
	a.store.mu.Unlock()
	out = append(out, inbox...)
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Created.Equal(out[j].Created) {
			return out[i].Key > out[j].Key
		}
		return out[i].Created.After(out[j].Created)
	})
	return out
}

func (a *App) updateMyNotifications(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Action string   `json:"action"` // read 标记已读，clear 清空当前所有通知
		Keys   []string `json:"keys"`   // 可选的已读通知标识，为空时处理当前所有分页的通知
	}
	if !decode(w, r, &in) {
		return
	}
	if in.Action != "read" && in.Action != "clear" {
		fail(w, 400, "通知操作无效")
		return
	}
	// 站内项目通知独立保存在协作数据库，按收件人更新，不影响旧发布/AI 结果来源。
	legacyKeys := []string{}
	inboxKeys := []string{}
	for _, key := range in.Keys {
		if strings.HasPrefix(key, "inbox:") {
			inboxKeys = append(inboxKeys, key)
		} else {
			legacyKeys = append(legacyKeys, key)
		}
	}
	all := len(in.Keys) == 0 || in.Action == "clear"
	if all || len(inboxKeys) > 0 {
		if err := a.updateInbox(r.Context(), u, in.Action, inboxKeys, all); err != nil {
			fail(w, 500, "通知状态保存失败")
			return
		}
	}
	if !all && len(legacyKeys) == 0 {
		writeJSON(w, 200, a.allMyNotifications(r, u))
		return
	}
	in.Keys = legacyKeys
	a.store.mu.Lock()
	visible := a.myNotificationsLocked(u, requestWorkspaceID(r))
	allowed := map[string]bool{}
	for _, item := range visible {
		allowed[item.Key] = true
	}
	for _, key := range in.Keys {
		if !allowed[key] {
			a.store.mu.Unlock()
			fail(w, 409, "通知结果已变化，请刷新后重试")
			return
		}
	}
	if a.store.state.NoticeStates == nil {
		a.store.state.NoticeStates = map[string]NoticeState{}
	}
	previous, existed := a.store.state.NoticeStates[u.ID]
	next := NoticeState{Read: map[string]bool{}, Hidden: map[string]bool{}}
	for key, value := range previous.Read {
		next.Read[key] = value
	}
	for key, value := range previous.Hidden {
		next.Hidden[key] = value
	}
	keys := in.Keys
	if len(keys) == 0 || in.Action == "clear" {
		keys = nil
		for _, item := range visible {
			keys = append(keys, item.Key)
		}
	}
	for _, key := range keys {
		if in.Action == "clear" {
			next.Hidden[key] = true
			delete(next.Read, key)
		} else {
			next.Read[key] = true
		}
	}
	a.store.state.NoticeStates[u.ID] = next
	if err := a.store.saveLocked(); err != nil {
		if existed {
			a.store.state.NoticeStates[u.ID] = previous
		} else {
			delete(a.store.state.NoticeStates, u.ID)
		}
		a.store.mu.Unlock()
		fail(w, 500, "通知状态保存失败")
		return
	}
	a.store.mu.Unlock()
	writeJSON(w, 200, a.allMyNotifications(r, u))
}
