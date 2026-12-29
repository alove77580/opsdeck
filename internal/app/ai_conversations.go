// 作者：Lethe；创建日期：2026-10-28。
package app

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

type AIMessage struct {
	Images    []AIImage `json:"-"`       // 本轮或历史图片的本机引用，仅在调用前读取
	ImageData []string  `json:"-"`       // 本次调用临时生成的图片数据地址，不持久化
	Role      string    `json:"role"`    // system 固定助手规则，user 用户提问，assistant 历史回答
	Content   string    `json:"content"` // 已脱敏的本轮或历史文本
}

type AIConversation struct {
	ID      string    `json:"id"`               // 本地会话唯一编号
	ActorID string    `json:"actorId"`          // 会话归属账号，管理员也不能接续其他账号的会话
	Title   string    `json:"title"`            // 首条问题或故障任务形成的会话标题
	TaskID  string    `json:"taskId,omitempty"` // 故障分析关联的发布任务，可为空
	Created time.Time `json:"created"`          // 会话创建时间
	Updated time.Time `json:"updated"`          // 最近一次提问或导入记录的时间
}

type AIPreference struct {
	AssistantAppearance  string `json:"assistantAppearance"`  // 当前账号选择的小柚、Live2D 或轻动态图片形象标识
	ShowAssistant        bool   `json:"showAssistant"`        // 当前账号是否显示全局悬浮助手，未配置时默认为显示
	AssistantHideSeconds *int   `json:"assistantHideSeconds"` // 贴边后自动隐藏的秒数，空值默认五秒，零表示不隐藏
	AssistantSize        int    `json:"assistantSize"`        // 悬浮形象缩放百分比，默认一百，范围六十至二百
	AssistantOpacity     int    `json:"assistantOpacity"`     // 悬浮形象透明度百分比，默认一百，范围三十至一百
}

func normalizeAIPreference(value AIPreference) AIPreference {
	// 已停用的形象统一回退，兼容账号之前保存的选择。
	if value.AssistantAppearance == "nepnep" {
		value.AssistantAppearance = "default"
	}
	if value.AssistantHideSeconds == nil {
		seconds := 5
		value.AssistantHideSeconds = &seconds
	}
	if value.AssistantSize == 0 {
		value.AssistantSize = 100
	}
	if value.AssistantOpacity == 0 {
		value.AssistantOpacity = 100
	}
	return value
}

func aiConversationTitle(value string) string {
	value = strings.Join(strings.Fields(value), " ")
	if value == "" {
		return "新会话"
	}
	runes := []rune(value)
	if len(runes) > 48 {
		return string(runes[:48]) + "…"
	}
	return value
}

// aiMigrateConversationsLocked 只建立旧问答与本地会话的归属关系，绝不重发旧问题或重复计费。
func (a *App) aiMigrateConversationsLocked() error {
	oldConversations, oldRecords := a.store.state.AIConversations, a.store.state.AIRecords
	conversations := append([]AIConversation{}, oldConversations...)
	records := append([]AIRecord{}, oldRecords...)
	groups := map[string]string{}
	for _, conversation := range conversations {
		if conversation.TaskID != "" {
			groups[conversation.ActorID+":"+conversation.TaskID] = conversation.ID
		}
	}
	changed := false
	for i := range records {
		record := &records[i]
		if record.ConversationID != "" || record.ActorID == "" {
			continue
		}
		group := record.ActorID + ":record:" + record.ID
		if record.TaskID != "" {
			group = record.ActorID + ":" + record.TaskID
		}
		id := groups[group]
		if id == "" {
			id = newID()
			groups[group] = id
			title := record.Prompt
			if record.TaskID != "" {
				for _, task := range a.store.state.Tasks {
					if task.ID == record.TaskID {
						title = "故障分析：" + task.TargetName
						break
					}
				}
			} else if record.Kind == "test" {
				title = "模型连通性测试：" + record.Model
			}
			conversations = append(conversations, AIConversation{ID: id, ActorID: record.ActorID, Title: aiConversationTitle(title), TaskID: record.TaskID, Created: record.Created, Updated: record.Created})
		}
		record.ConversationID = id
		for j := range conversations {
			if conversations[j].ID == id && conversations[j].Updated.Before(record.Created) {
				conversations[j].Updated = record.Created
			}
		}
		changed = true
	}
	if !changed {
		return nil
	}
	a.store.state.AIConversations, a.store.state.AIRecords = conversations, records
	if err := a.store.saveLocked(); err != nil {
		a.store.state.AIConversations, a.store.state.AIRecords = oldConversations, oldRecords
		return errors.New("历史问答迁入会话失败")
	}
	return nil
}

func (a *App) aiConversationLocked(userID, id string) (AIConversation, bool) {
	for _, conversation := range a.store.state.AIConversations {
		if conversation.ID == id && conversation.ActorID == userID {
			return conversation, true
		}
	}
	return AIConversation{}, false
}

func (a *App) aiConversationResultLocked(conversation AIConversation) map[string]any {
	records := []AIRecord{}
	for _, record := range a.store.state.AIRecords {
		if record.ConversationID == conversation.ID && record.ActorID == conversation.ActorID {
			records = append(records, a.aiPublicRecordLocked(record))
		}
	}
	sort.SliceStable(records, func(i, j int) bool { return records[i].Created.Before(records[j].Created) })
	return map[string]any{"conversation": conversation, "records": records}
}

func (a *App) aiListConversations(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	if err := a.aiMigrateConversationsLocked(); err != nil {
		fail(w, 500, err.Error())
		return
	}
	out := []AIConversation{}
	for _, conversation := range a.store.state.AIConversations {
		if conversation.ActorID == u.ID {
			out = append(out, conversation)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Updated.Equal(out[j].Updated) {
			return out[i].ID > out[j].ID
		}
		return out[i].Updated.After(out[j].Updated)
	})
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, out)
}

func (a *App) aiGetConversation(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	if err := a.aiMigrateConversationsLocked(); err != nil {
		fail(w, 500, err.Error())
		return
	}
	conversation, exists := a.aiConversationLocked(u.ID, r.PathValue("conversation"))
	if !exists {
		fail(w, 404, "会话不存在或不属于当前账号")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, a.aiConversationResultLocked(conversation))
}

func (a *App) aiCreateConversation(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		TaskID   string `json:"taskId"`   // 从故障任务进入会话时填写
		RecordID string `json:"recordId"` // 从本人历史问答或通知进入时填写
		Title    string `json:"title"`    // 新会话的可选标题
	}
	if !decode(w, r, &in) {
		return
	}
	if (in.TaskID != "" && in.RecordID != "") || len(in.Title) > 512 || !utf8.ValidString(in.Title) {
		fail(w, 400, "请指定一个有效的会话来源")
		return
	}
	preview := ""
	if in.TaskID != "" {
		task, err := a.aiTask(u, in.TaskID)
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		preview, _ = a.aiTaskPrompt(task)
		in.Title = "故障分析：" + task.TargetName
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	if err := a.aiMigrateConversationsLocked(); err != nil {
		fail(w, 500, err.Error())
		return
	}
	if in.RecordID != "" {
		for _, record := range a.store.state.AIRecords {
			if record.ID == in.RecordID && record.ActorID == u.ID {
				if conversation, exists := a.aiConversationLocked(u.ID, record.ConversationID); exists {
					writeJSON(w, 200, a.aiConversationResultLocked(conversation))
					return
				}
			}
		}
		fail(w, 404, "问答记录不存在或不属于当前账号")
		return
	}
	if in.TaskID != "" {
		for _, conversation := range a.store.state.AIConversations {
			if conversation.ActorID == u.ID && conversation.TaskID == in.TaskID {
				result := a.aiConversationResultLocked(conversation)
				result["preview"] = preview
				writeJSON(w, 200, result)
				return
			}
		}
	}
	now := time.Now()
	conversation := AIConversation{ID: newID(), ActorID: u.ID, Title: aiConversationTitle(in.Title), TaskID: in.TaskID, Created: now, Updated: now}
	old := a.store.state.AIConversations
	a.store.state.AIConversations = append(append([]AIConversation{}, old...), conversation)
	if a.store.saveLocked() != nil {
		a.store.state.AIConversations = old
		fail(w, 500, "新会话保存失败")
		return
	}
	result := a.aiConversationResultLocked(conversation)
	if preview != "" {
		result["preview"] = preview
	}
	writeJSON(w, 201, result)
}

// aiConversationContext 仅携带本人的历史轮次；保留最近完整轮次，明确记录未带入的范围。
func (a *App) aiConversationContext(records []AIRecord, prompt, serverID string, attachments ...[]AIImage) ([]AIMessage, string) {
	const budget = 64 << 10
	const perMessage = 16 << 10
	currentImages := []AIImage{}
	if len(attachments) > 0 {
		currentImages = attachments[0]
	}
	imageCount, imageBytes := len(currentImages), int64(0)
	for _, item := range currentImages {
		imageBytes += item.Size
	}
	total := 0
	pairs := [][]AIMessage{}
	for _, record := range records {
		if record.Status == "queued" || record.Status == "running" {
			continue
		}
		answer := record.Answer
		if answer == "" {
			answer = "上一轮未获得有效回答：" + record.Error
		}
		pairs = append(pairs, []AIMessage{{Role: "user", Content: a.aiSanitize(aiTruncate(record.Prompt, perMessage), serverID), Images: record.Images}, {Role: "assistant", Content: a.aiSanitize(aiTruncate(answer, perMessage), serverID)}})
		total++
	}
	used, kept := len(prompt), 0
	start := len(pairs)
	for i := len(pairs) - 1; i >= 0 && kept < 20; i-- {
		length := len(pairs[i][0].Content) + len(pairs[i][1].Content)
		bytes := int64(0)
		for _, item := range pairs[i][0].Images {
			bytes += item.Size
		}
		if used+length > budget || imageCount+len(pairs[i][0].Images) > aiContextImageLimit || imageBytes+bytes > aiContextImageBytes {
			break
		}
		used += length
		imageCount += len(pairs[i][0].Images)
		imageBytes += bytes
		start = i
		kept++
	}
	note := fmt.Sprintf("本轮携带最近 %d/%d 轮历史问答；文本上下文上限 64 KiB，历史单条最多 16 KiB。", kept, total)
	if kept < total {
		note += fmt.Sprintf("已省略前 %d 轮，未删除历史记录。", total-kept)
	}
	messages := []AIMessage{{Role: "system", Content: "你是云舵的中文助手。对故障区分事实与猜测；本轮操作范围以系统提供的工具和结构化授权为准。历史轮次的授权不适用于本轮。"}}
	for i := start; i < len(pairs); i++ {
		messages = append(messages, pairs[i]...)
	}
	if imageCount > 0 {
		note += fmt.Sprintf("本轮携带 %d 张图片（含历史），图片上下文最多 8 张、12 MiB。", imageCount)
	}
	messages = append(messages, AIMessage{Role: "user", Content: prompt, Images: currentImages})
	return messages, note
}

func (a *App) aiSendMessage(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		ReleaseGrant   *AIReleaseGrant `json:"releaseGrant"`   // 用户在本轮明确选定的发布范围
		AllowCodeWrite bool            `json:"allowCodeWrite"` // 本轮是否允许修改当前容器项目源码

		ImageIDs   []string `json:"imageIds"`   // 用户确认发送的本人图片编号
		Prompt     string   `json:"prompt"`     // 用户本轮确认发送的内容
		ProviderID string   `json:"providerId"` // 可选平台，默认使用配置中的默认值
		Model      string   `json:"model"`      // 可选模型，必须已启用
		RequestID  string   `json:"requestId"`  // 本次发送的唯一幂等标识
	}
	if !decode(w, r, &in) {
		return
	}
	if !a.consumeAIQuota(w, u) {
		return
	}
	if (strings.TrimSpace(in.Prompt) == "" && len(in.ImageIDs) == 0) || len(in.Prompt) > 48<<10 || !utf8.ValidString(in.Prompt) || !aiIdentifier.MatchString(in.RequestID) {
		fail(w, 400, "请填写有效问题和本次发送编号，问题最多 48 KiB")
		return
	}
	if err := a.aiValidateAgentGrant(r.Context(), u, in.ReleaseGrant, in.AllowCodeWrite); err != nil {
		fail(w, 403, err.Error())
		return
	}
	images, imageErr := a.aiOwnedImages(u.ID, in.ImageIDs)
	if imageErr != nil {
		fail(w, 400, imageErr.Error())
		return
	}
	a.store.mu.Lock()
	conversation, exists := a.aiConversationLocked(u.ID, r.PathValue("conversation"))
	config := a.aiAccountConfigLocked(u.ID)
	records := []AIRecord{}
	for _, record := range a.store.state.AIRecords {
		if record.ConversationID == conversation.ID && record.ActorID == u.ID {
			records = append(records, record)
		}
	}
	a.store.mu.Unlock()
	if !exists {
		fail(w, 404, "会话不存在或不属于当前账号")
		return
	}
	serverID := ""
	if conversation.TaskID != "" {
		if task, err := a.task(conversation.TaskID); err == nil {
			serverID = task.ServerID
		}
	}
	prompt := a.aiSanitize(strings.TrimSpace(in.Prompt), serverID)
	if prompt == "" {
		prompt = "请分析所附图片。"
	}
	if in.ProviderID == "" {
		in.ProviderID = config.DefaultProviderID
	}
	if in.Model == "" {
		in.Model = config.DefaultModelID
	}
	var provider AIProvider
	var model AIModel
	found := false
	for _, candidate := range config.Providers {
		if candidate.ID == in.ProviderID {
			provider = candidate
			for _, item := range candidate.Models {
				if item.ID == in.Model && item.Enabled {
					model = item
					found = true
					break
				}
			}
		}
	}
	if !found {
		fail(w, 400, "请先配置并启用默认模型，或选择已启用的模型")
		return
	}
	credentials, err := a.store.decrypt(provider.Secret)
	if err != nil {
		fail(w, 500, "模型密钥无法读取，请在当前账号重新保存配置")
		return
	}
	sort.SliceStable(records, func(i, j int) bool { return records[i].Created.Before(records[j].Created) })
	messages, note := a.aiConversationContext(records, prompt, serverID, images)
	digest := sha256.Sum256([]byte(conversation.ID + "\n" + in.RequestID))
	record := AIRecord{ID: newID(), ActorID: u.ID, Actor: u.Username, ActorName: userDisplay(u), ConversationID: conversation.ID, TaskID: conversation.TaskID, RequestID: in.RequestID, Kind: "chat", ReleaseGrant: in.ReleaseGrant, AllowCodeWrite: in.AllowCodeWrite, Images: images, ProviderID: provider.ID, ProviderName: provider.Name, Model: model.ID, Prompt: prompt, Messages: messages, ContextNote: note, Status: "queued", Created: time.Now(), Currency: model.Currency, InputPrice: model.InputPrice, OutputPrice: model.OutputPrice, Fingerprint: hex.EncodeToString(digest[:])}
	result, created, err := a.aiReserve(record, true)
	if err != nil {
		fail(w, 409, err.Error())
		return
	}
	if created {
		go a.aiRun(record, provider, credentials.Password, serverID)
	}
	writeJSON(w, 202, result)
}

func (a *App) aiGetPreferences(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	a.store.mu.Lock()
	value, exists := a.store.state.AIPreferences[u.ID]
	a.store.mu.Unlock()
	if !exists {
		value.ShowAssistant = true
	}
	value = normalizeAIPreference(value)
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, value)
}

func (a *App) aiSavePreferences(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in AIPreference
	if !decode(w, r, &in) {
		return
	}
	in = normalizeAIPreference(in)
	if *in.AssistantHideSeconds < 0 || *in.AssistantHideSeconds > 120 || in.AssistantSize < 60 || in.AssistantSize > 200 || in.AssistantOpacity < 30 || in.AssistantOpacity > 100 {
		fail(w, 400, "助手设置超出允许范围")
		return
	}
	if !a.allowedAssistantAppearance(in.AssistantAppearance) {
		fail(w, 400, "请选择内置或已挂载的助手形象")
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	if a.store.state.AIPreferences == nil {
		a.store.state.AIPreferences = map[string]AIPreference{}
	}
	old, exists := a.store.state.AIPreferences[u.ID]
	a.store.state.AIPreferences[u.ID] = in
	if a.store.saveLocked() != nil {
		if exists {
			a.store.state.AIPreferences[u.ID] = old
		} else {
			delete(a.store.state.AIPreferences, u.ID)
		}
		fail(w, 500, "助手显示偏好保存失败")
		return
	}
	writeJSON(w, 200, in)
}

var mountedAssistantIDPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

// 仅允许内置原创形象以及通过 AUTOSHIP_LIVE2D_DIR/models.json 显式挂载的合法模型 ID。
func (a *App) allowedAssistantAppearance(id string) bool {
	switch id {
	case "", "default":
		return true
	}
	if !mountedAssistantIDPattern.MatchString(id) {
		return false
	}
	raw, err := os.ReadFile(filepath.Join(a.live2dRootDir(), "models.json"))
	if err != nil {
		return false
	}
	var models []struct {
		ID  string `json:"id"`
		URL string `json:"url"`
	}
	if json.Unmarshal(raw, &models) != nil {
		return false
	}
	for _, item := range models {
		if item.ID == id && strings.HasPrefix(item.URL, "/live2d/") && !strings.Contains(item.URL, "..") {
			return true
		}
	}
	return false
}
