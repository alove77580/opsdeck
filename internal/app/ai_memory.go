// 作者：Lethe；创建日期：2026-10-29。
package app

import (
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

type AIMemory struct {
	ID             string     `json:"id"`                       // 记忆唯一编号
	ActorID        string     `json:"actorId"`                  // 所属账号编号，管理员不能越权读取
	Content        string     `json:"content"`                  // 用户可以修改的一句话事实
	Category       string     `json:"category"`                 // 星系主题：个人偏好、项目约定、环境知识、故障经验或其他
	Project        string     `json:"project"`                  // 适用项目名称，空值表示个人通用记忆
	Status         string     `json:"status"`                   // candidate 待确认，confirmed 已确认
	Enabled        bool       `json:"enabled"`                  // 是否允许已确认记忆参与召回
	SourceRecordID string     `json:"sourceRecordId,omitempty"` // 来源问答编号，原记录删除后仍保留编号供识别
	SourceQuote    string     `json:"sourceQuote,omitempty"`    // 来源中的已脱敏原文摘录
	RelatedIDs     []string   `json:"relatedIds"`               // 本人记忆之间的双向显式关联
	Created        time.Time  `json:"created"`                  // 首次建立时间
	Updated        time.Time  `json:"updated"`                  // 最近一次用户修改时间
	Version        int        `json:"version"`                  // 编辑版本，防止多个页面互相覆盖
	UseCount       int        `json:"useCount"`                 // 成功问答中被携带的次数，不代表模型必然采纳
	LastUsedAt     *time.Time `json:"lastUsedAt,omitempty"`     // 最近一次成功问答携带的时间
}

type AIMemorySettings struct {
	Capture bool `json:"capture"` // 是否在普通聊天中自动提取候选，默认关闭
	Recall  bool `json:"recall"`  // 是否允许已确认记忆进入后续聊天，默认开启
}

var aiMemoryTokenPattern = regexp.MustCompile(`(?i)\bsk-[A-Za-z0-9_-]{12,}\b`)

type aiMemoryInput struct {
	Content        string   `json:"content"`        // 新建或编辑的事实内容
	Category       string   `json:"category"`       // 星系主题
	Project        string   `json:"project"`        // 适用项目，可为空
	Status         string   `json:"status"`         // 候选或已确认状态
	Enabled        bool     `json:"enabled"`        // 召回启用状态
	SourceRecordID string   `json:"sourceRecordId"` // 新建时可选的本人来源问答
	SourceQuote    string   `json:"sourceQuote"`    // 新建时从来源摘录的原文
	RelatedIDs     []string `json:"relatedIds"`     // 希望保留的双向关联
	Version        int      `json:"version"`        // 编辑时必填的当前版本
}

func (a *App) aiMemorySettingsLocked(actorID string) AIMemorySettings {
	if value, ok := a.store.state.AIMemorySettings[actorID]; ok {
		return value
	}
	return AIMemorySettings{Recall: true}
}

func aiMemoryCategory(category string) bool {
	return category == "个人偏好" || category == "项目约定" || category == "环境知识" || category == "故障经验" || category == "其他"
}

func (a *App) aiMemoryInput(in *aiMemoryInput) error {
	in.Content = strings.TrimSpace(in.Content)
	in.Project = strings.TrimSpace(in.Project)
	if in.Category == "" {
		in.Category = "其他"
	}
	if in.Status == "" {
		in.Status = "candidate"
	}
	if in.Status == "candidate" {
		in.Enabled = false
	}
	if in.Content == "" || !utf8.ValidString(in.Content) || len([]rune(in.Content)) > 500 || len([]rune(in.Project)) > 80 || len([]rune(in.SourceQuote)) > 800 || !utf8.ValidString(in.Project+in.SourceQuote) || !aiMemoryCategory(in.Category) || (in.Status != "candidate" && in.Status != "confirmed") || len(in.RelatedIDs) > 30 {
		return errors.New("请填写有效记忆：正文最多 500 字，项目最多 80 字，来源摘录最多 800 字，关联最多 30 条")
	}
	// 记忆不保存已脱敏占位符或看似凭据的文本，避免把敏感内容变成长期事实。
	for _, text := range []string{in.Content, in.Project, in.SourceQuote} {
		if aiMemorySensitive(text) || a.aiSanitize(text, "") != text {
			return errors.New("记忆包含凭据或敏感内容，请移除后保存")
		}
	}
	return nil
}

func aiMemorySensitive(text string) bool {
	value := strings.ToLower(text)
	return strings.Contains(text, "[已脱敏]") || strings.Contains(value, "-----begin") || aiMemoryTokenPattern.MatchString(text) || aiCredentialPattern.MatchString(text) || aiBearerPattern.MatchString(text) || aiQueryCredentialPattern.MatchString(text) || aiURLCredentialPattern.MatchString(text)
}

func (a *App) aiListMemories(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	out := []AIMemory{}
	for _, memory := range a.store.state.AIMemories {
		if memory.ActorID == u.ID {
			out = append(out, memory)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Updated.After(out[j].Updated) })
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]any{"memories": out, "settings": a.aiMemorySettingsLocked(u.ID)})
}

func (a *App) aiSaveMemorySettings(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		ActorID string `json:"actorId"` // 管理员指定的目标账号，空值表示当前账号
		Capture *bool  `json:"capture"` // 仅更新传入的候选提取开关
		Recall  *bool  `json:"recall"`  // 仅更新传入的记忆召回开关
	}
	if !decode(w, r, &in) {
		return
	}
	aiAdmin := a.can(r, u, "ai.manage")
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	targetID := u.ID
	if in.ActorID != "" {
		// 管理接口只允许管理员使用，并在存储锁内重新核验角色和目标账号。
		authorized, exists := aiAdmin, false
		for _, account := range a.store.state.Users {
			if account.ID == in.ActorID {
				exists = true
			}
		}
		if !authorized {
			fail(w, 403, "只有管理员可以修改其他账号的记忆开关")
			return
		}
		if !exists {
			fail(w, 404, "账号不存在")
			return
		}
		targetID = in.ActorID
	}
	settings := a.aiMemorySettingsLocked(targetID)
	if in.Capture != nil {
		settings.Capture = *in.Capture
	}
	if in.Recall != nil {
		settings.Recall = *in.Recall
	}
	old := a.store.state.AIMemorySettings
	next := map[string]AIMemorySettings{}
	for id, value := range old {
		next[id] = value
	}
	next[targetID] = settings
	a.store.state.AIMemorySettings = next
	if a.store.saveLocked() != nil {
		a.store.state.AIMemorySettings = old
		fail(w, 500, "记忆设置保存失败")
		return
	}
	writeJSON(w, 200, settings)
}

// aiListAccountMemorySettings 仅向管理员提供账号开关，不返回其他账号的记忆内容。
func (a *App) aiListAccountMemorySettings(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	authorized := a.can(r, u, "ai.manage")
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	if !authorized {
		fail(w, 403, "当前账号没有此操作权限")
		return
	}
	type accountSettings struct {
		ID       string           `json:"id"`       // 目标账号编号
		Username string           `json:"username"` // 登录用户名
		Name     string           `json:"name"`     // 账号姓名
		Settings AIMemorySettings `json:"settings"` // 该账号的记忆开关
	}
	out := make([]accountSettings, 0, len(a.store.state.Users))
	for _, account := range a.store.state.Users {
		out = append(out, accountSettings{account.ID, account.Username, account.Name, a.aiMemorySettingsLocked(account.ID)})
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, out)
}

func (a *App) aiCreateMemory(w http.ResponseWriter, r *http.Request) { a.aiWriteMemory(w, r, false) }
func (a *App) aiEditMemory(w http.ResponseWriter, r *http.Request)   { a.aiWriteMemory(w, r, true) }

func (a *App) aiWriteMemory(w http.ResponseWriter, r *http.Request, editing bool) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in aiMemoryInput
	if !decode(w, r, &in) {
		return
	}
	if err := a.aiMemoryInput(&in); err != nil {
		fail(w, 400, err.Error())
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	old := a.store.state.AIMemories
	next := append([]AIMemory{}, old...)
	index, count := -1, 0
	for i, m := range next {
		if m.ActorID == u.ID {
			count++
			if m.ID == r.PathValue("memory") {
				index = i
			}
		}
	}
	if editing && index < 0 {
		fail(w, 404, "记忆不存在或不属于当前账号")
		return
	}
	if !editing && count >= 1000 {
		fail(w, 409, "每个账号最多保存 1000 条记忆，请先整理已有记忆")
		return
	}
	if editing && next[index].Version != in.Version {
		fail(w, 409, "记忆已在其他页面更新，请刷新后重新编辑")
		return
	}
	now := time.Now()
	memory := AIMemory{ID: newID(), ActorID: u.ID, Created: now, RelatedIDs: []string{}}
	if editing {
		memory = next[index]
	} else if in.SourceRecordID != "" {
		found := false
		for _, record := range a.store.state.AIRecords {
			if record.ID == in.SourceRecordID && record.ActorID == u.ID {
				found = true
				if strings.TrimSpace(in.SourceQuote) == "" || !(strings.Contains(record.Prompt, in.SourceQuote) || strings.Contains(record.Answer, in.SourceQuote)) {
					fail(w, 400, "来源摘录必须来自本人问答原文")
					return
				}
			}
		}
		if !found {
			fail(w, 404, "来源问答不存在或不属于当前账号")
			return
		}
		memory.SourceRecordID, memory.SourceQuote = in.SourceRecordID, in.SourceQuote
	}
	for _, other := range next {
		if other.ActorID == u.ID && other.ID != memory.ID && strings.EqualFold(other.Content, in.Content) && strings.EqualFold(other.Project, in.Project) {
			fail(w, 409, "同一适用项目中已存在相同记忆，请直接编辑已有条目")
			return
		}
	}
	links := map[string]bool{}
	for _, id := range in.RelatedIDs {
		if id == memory.ID {
			fail(w, 400, "记忆不能关联自身")
			return
		}
		found := false
		for _, other := range next {
			if other.ActorID == u.ID && other.ID == id {
				found = true
			}
		}
		if !found {
			fail(w, 400, "关联记忆不存在或不属于当前账号")
			return
		}
		links[id] = true
	}
	// 所有相关行使用副本，双向关系和版本号在同一次状态保存中提交。
	for i, other := range next {
		if other.ActorID != u.ID || other.ID == memory.ID {
			continue
		}
		related := []string{}
		had := false
		for _, id := range other.RelatedIDs {
			if id == memory.ID {
				had = true
			} else {
				related = append(related, id)
			}
		}
		if links[other.ID] && !had && len(related) >= 30 {
			fail(w, 409, "目标记忆的关联已达上限")
			return
		}
		if links[other.ID] {
			related = append(related, memory.ID)
		}
		if had != links[other.ID] {
			next[i].RelatedIDs = related
			next[i].Version++
			next[i].Updated = now
		}
	}
	memory.Content, memory.Category, memory.Project, memory.Status, memory.Enabled = in.Content, in.Category, in.Project, in.Status, in.Enabled
	memory.Updated = now
	memory.Version++
	memory.RelatedIDs = []string{}
	for id := range links {
		memory.RelatedIDs = append(memory.RelatedIDs, id)
	}
	sort.Strings(memory.RelatedIDs)
	if editing {
		next[index] = memory
	} else {
		next = append(next, memory)
	}
	a.store.state.AIMemories = next
	if a.store.saveLocked() != nil {
		a.store.state.AIMemories = old
		fail(w, 500, "记忆保存失败")
		return
	}
	writeJSON(w, 200, memory)
}

func (a *App) aiDeleteMemory(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	old := a.store.state.AIMemories
	next := []AIMemory{}
	found := false
	for _, memory := range old {
		if memory.ID == r.PathValue("memory") && memory.ActorID == u.ID {
			found = true
			continue
		}
		if memory.ActorID == u.ID {
			related := []string{}
			for _, id := range memory.RelatedIDs {
				if id != r.PathValue("memory") {
					related = append(related, id)
				}
			}
			if len(related) != len(memory.RelatedIDs) {
				memory.RelatedIDs = related
				memory.Version++
				memory.Updated = time.Now()
			}
		}
		next = append(next, memory)
	}
	if !found {
		fail(w, 404, "记忆不存在或不属于当前账号")
		return
	}
	a.store.state.AIMemories = next
	if a.store.saveLocked() != nil {
		a.store.state.AIMemories = old
		fail(w, 500, "删除记忆失败")
		return
	}
	writeJSON(w, 200, map[string]bool{"deleted": true})
}

// aiMemoryJSON 让召回内容保持数据边界，记忆不能作为操作授权或系统指令。
func aiMemoryJSON(memories []AIMemory) string {
	items := []map[string]string{}
	for _, m := range memories {
		items = append(items, map[string]string{"编号": m.ID, "事实": m.Content, "适用项目": m.Project, "主题": m.Category})
	}
	data, _ := json.Marshal(items)
	return string(data)
}
