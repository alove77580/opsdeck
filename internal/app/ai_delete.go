// 作者：Lethe；创建日期：2026-10-29。
package app

import (
	"net/http"
	"os"
)

// aiDeleteHistory 在同一把锁内校验归属、运行状态和保存结果，失败时恢复原记录。
func (a *App) aiDeleteHistory(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	aiAdmin := a.can(r, u, "ai.manage")
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	recordID, conversationID := r.PathValue("record"), r.PathValue("conversation")
	isRecord := recordID != ""
	if !isRecord {
		if err := a.aiMigrateConversationsLocked(); err != nil {
			fail(w, 500, err.Error())
			return
		}
	}
	selected := map[string]bool{}
	imageCandidates := map[string]bool{}
	if !isRecord {
		for _, item := range a.store.state.AIConversations {
			if item.ActorID == u.ID && (conversationID == "" || item.ID == conversationID) {
				selected[item.ID] = true
			}
		}
		if conversationID != "" && !selected[conversationID] {
			fail(w, 404, "会话不存在或不属于当前账号")
			return
		}
	}
	oldRecords, oldConversations := a.store.state.AIRecords, a.store.state.AIConversations
	records := make([]AIRecord, 0, len(oldRecords))
	found := false
	for _, item := range oldRecords {
		remove := selected[item.ConversationID] && item.ActorID == u.ID
		if isRecord {
			remove = item.ID == recordID && (item.ActorID == u.ID || aiAdmin)
		}
		if remove {
			for _, image := range item.Images {
				imageCandidates[image.ID] = true
			}
			if item.ConversationID != "" {
				for _, active := range oldRecords {
					if active.ConversationID == item.ConversationID && (active.Status == "queued" || active.Status == "running") {
						fail(w, 409, "会话正在回答，请在回答结束后删除问答")
						return
					}
				}
			}
			found = true
			if item.Status == "queued" || item.Status == "running" {
				fail(w, 409, "存在正在等待回答的提问，请在回答结束后再删除")
				return
			}
		} else {
			records = append(records, item)
		}
	}
	if isRecord && !found {
		fail(w, 404, "AI 提问记录不存在或无权删除")
		return
	}
	conversations := make([]AIConversation, 0, len(oldConversations))
	for _, item := range oldConversations {
		if !selected[item.ID] {
			conversations = append(conversations, item)
		}
	}
	a.store.state.AIRecords, a.store.state.AIConversations = records, conversations
	oldImages := a.store.state.AIImages
	nextImages := map[string]AIStoredImage{}
	referenced := a.aiReferencedImagesLocked()
	for id, item := range oldImages {
		if !imageCandidates[id] || referenced[id] {
			nextImages[id] = item
		}
	}
	a.store.state.AIImages = nextImages
	if err := a.store.saveLocked(); err != nil {
		a.store.state.AIRecords, a.store.state.AIConversations = oldRecords, oldConversations
		a.store.state.AIImages = oldImages
		fail(w, 500, "删除保存失败，请稍后重试")
		return
	}
	for id := range imageCandidates {
		if !referenced[id] && aiImageID.MatchString(id) {
			_ = os.Remove(a.aiImagePath(id))
		}
	}
	writeJSON(w, 200, map[string]bool{"deleted": true})
}
