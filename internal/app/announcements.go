// 作者：Lethe；创建日期：2026-12-20。
// 官网公告系统：管理后台发布/编辑/删除公告，官网首页未读弹窗与小铃铛分页加载。
package app

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Announcement 表示一条官网/客户端公告记录。
type Announcement struct {
	ID          string    `json:"id"`
	Title       string    `json:"title"`
	Content     string    `json:"content"`
	Category    string    `json:"category"` // info / update / activity / maintenance / important
	Pinned      bool      `json:"pinned"`
	Popup       bool      `json:"popup"`
	ClientPopup bool      `json:"clientPopup"`
	Published   bool      `json:"published"`
	CreatedBy   string    `json:"createdBy,omitempty"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

type announcementStoreFile struct {
	Items []Announcement `json:"items"`
}

type announcementRuntime struct {
	mu    sync.Mutex
	items []Announcement
}

var (
	announcementRegistryMu sync.Mutex
	announcementRegistry   = map[*App]*announcementRuntime{}
)

func (a *App) announcementState() *announcementRuntime {
	announcementRegistryMu.Lock()
	defer announcementRegistryMu.Unlock()
	if rt, ok := announcementRegistry[a]; ok {
		return rt
	}
	rt := &announcementRuntime{items: []Announcement{}}
	if a.store != nil {
		if raw, err := os.ReadFile(filepath.Join(a.store.dir, "announcements.json")); err == nil && len(raw) <= 4<<20 {
			var file announcementStoreFile
			if json.Unmarshal(raw, &file) == nil && file.Items != nil {
				rt.items = file.Items
			}
		}
	}
	announcementRegistry[a] = rt
	return rt
}

func (a *App) persistAnnouncementsLocked(rt *announcementRuntime) error {
	if a.store == nil {
		return nil
	}
	items := append([]Announcement(nil), rt.items...)
	sortAnnouncements(items)
	return writeDistributionJSON(filepath.Join(a.store.dir, "announcements.json"), announcementStoreFile{Items: items})
}

func sortAnnouncements(items []Announcement) {
	sort.Slice(items, func(i, j int) bool {
		if items[i].Pinned != items[j].Pinned {
			return items[i].Pinned
		}
		if !items[i].CreatedAt.Equal(items[j].CreatedAt) {
			return items[i].CreatedAt.After(items[j].CreatedAt)
		}
		return items[i].ID > items[j].ID
	})
}

func normalizeAnnouncementCategory(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "update", "activity", "maintenance", "important", "info":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "info"
	}
}

// registerAnnouncementsAndRelayPing 注册公告系统与中继批量测速接口。
func (a *App) registerAnnouncementsAndRelayPing(m *http.ServeMux) {
	m.HandleFunc("GET /api/announcements", a.publicAnnouncementsHTTP)
	m.HandleFunc("GET /api/announcements/latest", a.publicAnnouncementLatestHTTP)
	m.HandleFunc("GET /api/announcements/client-latest", a.publicClientAnnouncementLatestHTTP)
	m.HandleFunc("GET /api/admin/commercial/announcements", a.adminAnnouncementsHTTP)
	m.HandleFunc("POST /api/admin/commercial/announcements", a.adminAnnouncementsHTTP)
	m.HandleFunc("PATCH /api/admin/commercial/announcements/{id}", a.adminAnnouncementItemHTTP)
	m.HandleFunc("DELETE /api/admin/commercial/announcements/{id}", a.adminAnnouncementItemHTTP)
	m.HandleFunc("POST /api/admin/commercial/relays/ping", a.adminRelaysPingHTTP)
}

func (a *App) publicAnnouncementsHTTP(w http.ResponseWriter, r *http.Request) {
	offset, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("offset")))
	if offset < 0 {
		offset = 0
	}
	limit, _ := strconv.Atoi(strings.TrimSpace(r.URL.Query().Get("limit")))
	if limit <= 0 || limit > 50 {
		limit = 10
	}
	rt := a.announcementState()
	rt.mu.Lock()
	published := make([]Announcement, 0, len(rt.items))
	for _, it := range rt.items {
		if it.Published {
			published = append(published, it)
		}
	}
	rt.mu.Unlock()
	sortAnnouncements(published)

	total := len(published)
	if offset > total {
		offset = total
	}
	end := offset + limit
	if end > total {
		end = total
	}
	page := published[offset:end]
	hasMore := end < total
	writeJSON(w, 200, map[string]any{
		"items":      page,
		"total":      total,
		"offset":     offset,
		"limit":      limit,
		"hasMore":    hasMore,
		"nextOffset": end,
	})
}

func (a *App) publicAnnouncementLatestHTTP(w http.ResponseWriter, r *http.Request) {
	rt := a.announcementState()
	rt.mu.Lock()
	candidates := make([]Announcement, 0)
	for _, it := range rt.items {
		if it.Published && it.Popup {
			candidates = append(candidates, it)
		}
	}
	rt.mu.Unlock()
	sortAnnouncements(candidates)
	if len(candidates) == 0 {
		writeJSON(w, 200, map[string]any{"item": nil})
		return
	}
	writeJSON(w, 200, map[string]any{"item": candidates[0]})
}

func (a *App) publicClientAnnouncementLatestHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	rt := a.announcementState()
	rt.mu.Lock()
	candidates := make([]Announcement, 0)
	for _, it := range rt.items {
		if it.Published && it.ClientPopup {
			candidates = append(candidates, it)
		}
	}
	rt.mu.Unlock()
	sortAnnouncements(candidates)
	if len(candidates) == 0 {
		writeJSON(w, 200, map[string]any{"item": nil})
		return
	}
	writeJSON(w, 200, map[string]any{"item": candidates[0]})
}

func (a *App) adminAnnouncementsHTTP(w http.ResponseWriter, r *http.Request) {
	actor, ok := a.requireCommercialAdmin(w, r)
	if !ok {
		return
	}
	rt := a.announcementState()
	if r.Method == http.MethodGet {
		rt.mu.Lock()
		items := append([]Announcement(nil), rt.items...)
		rt.mu.Unlock()
		sortAnnouncements(items)
		writeJSON(w, 200, map[string]any{"items": items})
		return
	}
	if r.Method == http.MethodPost {
		var req struct {
			Title     string `json:"title"`
			Content   string `json:"content"`
			Category  string `json:"category"`
			Pinned      bool   `json:"pinned"`
			Popup       *bool  `json:"popup"`
			ClientPopup *bool  `json:"clientPopup"`
			Published   *bool  `json:"published"`
		}
		if !decode(w, r, &req) {
			return
		}
		title := strings.TrimSpace(req.Title)
		content := strings.TrimSpace(req.Content)
		if title == "" || len([]rune(title)) > 120 {
			fail(w, 400, "公告标题不能为空且不超过 120 个字符")
			return
		}
		if content == "" || len([]rune(content)) > 8000 {
			fail(w, 400, "公告正文不能为空且不超过 8000 个字符")
			return
		}
		popup := true
		if req.Popup != nil {
			popup = *req.Popup
		}
		clientPopup := false
		if req.ClientPopup != nil {
			clientPopup = *req.ClientPopup
		}
		published := true
		if req.Published != nil {
			published = *req.Published
		}
		now := a.now()
		item := Announcement{
			ID:          "ann_" + newID()[:12],
			Title:       title,
			Content:     content,
			Category:    normalizeAnnouncementCategory(req.Category),
			Pinned:      req.Pinned,
			Popup:       popup,
			ClientPopup: clientPopup,
			Published:   published,
			CreatedBy:   userDisplay(actor),
			CreatedAt:   now,
			UpdatedAt:   now,
		}
		rt.mu.Lock()
		prev := append([]Announcement(nil), rt.items...)
		rt.items = append([]Announcement{item}, rt.items...)
		if err := a.persistAnnouncementsLocked(rt); err != nil {
			rt.items = prev
			rt.mu.Unlock()
			fail(w, 500, "保存公告失败")
			return
		}
		rt.mu.Unlock()
		writeJSON(w, 201, map[string]any{"item": item})
		return
	}
	fail(w, 405, "不支持的请求方法")
}

func (a *App) adminAnnouncementItemHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.requireCommercialAdmin(w, r); !ok {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		fail(w, 400, "缺少公告标识")
		return
	}
	rt := a.announcementState()
	if r.Method == http.MethodDelete {
		rt.mu.Lock()
		idx := -1
		for i, it := range rt.items {
			if it.ID == id {
				idx = i
				break
			}
		}
		if idx < 0 {
			rt.mu.Unlock()
			fail(w, 404, "公告不存在")
			return
		}
		prev := append([]Announcement(nil), rt.items...)
		rt.items = append(rt.items[:idx], rt.items[idx+1:]...)
		if err := a.persistAnnouncementsLocked(rt); err != nil {
			rt.items = prev
			rt.mu.Unlock()
			fail(w, 500, "删除公告失败")
			return
		}
		rt.mu.Unlock()
		writeJSON(w, 200, map[string]bool{"ok": true})
		return
	}
	if r.Method == http.MethodPatch {
		var req struct {
			Title     *string `json:"title"`
			Content   *string `json:"content"`
			Category  *string `json:"category"`
			Pinned      *bool   `json:"pinned"`
			Popup       *bool   `json:"popup"`
			ClientPopup *bool   `json:"clientPopup"`
			Published   *bool   `json:"published"`
		}
		if !decode(w, r, &req) {
			return
		}
		rt.mu.Lock()
		idx := -1
		for i, it := range rt.items {
			if it.ID == id {
				idx = i
				break
			}
		}
		if idx < 0 {
			rt.mu.Unlock()
			fail(w, 404, "公告不存在")
			return
		}
		backup := rt.items[idx]
		it := backup
		if req.Title != nil {
			t := strings.TrimSpace(*req.Title)
			if t == "" || len([]rune(t)) > 120 {
				rt.mu.Unlock()
				fail(w, 400, "公告标题不能为空且不超过 120 个字符")
				return
			}
			it.Title = t
		}
		if req.Content != nil {
			c := strings.TrimSpace(*req.Content)
			if c == "" || len([]rune(c)) > 8000 {
				rt.mu.Unlock()
				fail(w, 400, "公告正文不能为空且不超过 8000 个字符")
				return
			}
			it.Content = c
		}
		if req.Category != nil {
			it.Category = normalizeAnnouncementCategory(*req.Category)
		}
		if req.Pinned != nil {
			it.Pinned = *req.Pinned
		}
		if req.Popup != nil {
			it.Popup = *req.Popup
		}
		if req.ClientPopup != nil {
			it.ClientPopup = *req.ClientPopup
		}
		if req.Published != nil {
			it.Published = *req.Published
		}
		it.UpdatedAt = a.now()
		rt.items[idx] = it
		if err := a.persistAnnouncementsLocked(rt); err != nil {
			rt.items[idx] = backup
			rt.mu.Unlock()
			fail(w, 500, "更新公告失败")
			return
		}
		rt.mu.Unlock()
		writeJSON(w, 200, map[string]any{"item": it})
		return
	}
	fail(w, 405, "不支持的请求方法")
}
