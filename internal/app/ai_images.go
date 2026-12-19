// 作者：Lethe；创建日期：2026-10-29。
package app

import (
	"bytes"
	"encoding/base64"
	"errors"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const aiImageLimit = 3 << 20
const aiMessageImageLimit = 4
const aiContextImageLimit = 8
const aiContextImageBytes = 12 << 20

type AIImage struct {
	ID          string `json:"id"`          // 本机保存的随机图片编号，不接受客户端文件路径
	Name        string `json:"name"`        // 图片显示名称
	ContentType string `json:"contentType"` // 已校验的 PNG 或 JPEG 类型
	Size        int64  `json:"size"`        // 原始图片字节数
	Width       int    `json:"width"`       // 图片像素宽度
	Height      int    `json:"height"`      // 图片像素高度
}

type AIStoredImage struct {
	AIImage           // 已校验的图片元数据
	ActorID string    `json:"actorId"` // 图片上传账号，不能被其他账号接续使用
	Created time.Time `json:"created"` // 上传时间，未发送图片超过一天后可清理
}

var aiImageID = regexp.MustCompile(`^[a-f0-9]{32}$`)

func (a *App) aiImagePath(id string) string { return filepath.Join(a.store.dir, "ai-images", id) }

func (a *App) aiReferencedImagesLocked() map[string]bool {
	ids := map[string]bool{}
	for _, record := range a.store.state.AIRecords {
		for _, item := range record.Images {
			ids[item.ID] = true
		}
	}
	return ids
}

func (a *App) aiUploadImage(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, aiImageLimit+(64<<10))
	if r.ParseMultipartForm(aiImageLimit) != nil {
		fail(w, 400, "图片上传失败，单张最多 3 MiB")
		return
	}
	defer r.MultipartForm.RemoveAll()
	file, header, err := r.FormFile("image")
	if err != nil {
		fail(w, 400, "请选择一张图片")
		return
	}
	defer file.Close()
	raw, err := io.ReadAll(io.LimitReader(file, aiImageLimit+1))
	if err != nil || len(raw) == 0 || len(raw) > aiImageLimit {
		fail(w, 400, "图片为空或超过 3 MiB")
		return
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || (format != "png" && format != "jpeg") || config.Width <= 0 || config.Height <= 0 || config.Width > 4096 || config.Height > 4096 || int64(config.Width)*int64(config.Height) > 16<<20 {
		fail(w, 400, "仅支持有效的 PNG/JPEG 图片，长宽不超过 4096 像素")
		return
	}
	// 完整解码排除只有图片头、正文已损坏的文件。
	if _, _, err := image.Decode(bytes.NewReader(raw)); err != nil {
		fail(w, 400, "图片内容损坏，请重新粘贴")
		return
	}
	name := filepath.Base(strings.ReplaceAll(header.Filename, "\\", "/"))
	if name == "" || name == "." {
		name = "聊天图片"
	}
	if runes := []rune(name); len(runes) > 120 {
		name = string(runes[:120])
	}
	contentType := "image/png"
	if format == "jpeg" {
		contentType = "image/jpeg"
	}
	item := AIStoredImage{AIImage: AIImage{ID: newID(), Name: name, ContentType: contentType, Size: int64(len(raw)), Width: config.Width, Height: config.Height}, ActorID: u.ID, Created: time.Now()}
	if os.MkdirAll(filepath.Join(a.store.dir, "ai-images"), 0700) != nil {
		fail(w, 500, "图片目录无法创建")
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	used := a.aiReferencedImagesLocked()
	old := a.store.state.AIImages
	next := map[string]AIStoredImage{}
	garbage := []string{}
	pending := 0
	for id, existing := range old {
		if !used[id] && time.Since(existing.Created) > 24*time.Hour {
			garbage = append(garbage, id)
			continue
		}
		next[id] = existing
		if existing.ActorID == u.ID && !used[id] {
			pending++
		}
	}
	if pending >= 32 {
		fail(w, 400, "未发送图片较多，请先发送或移除现有图片")
		return
	}
	if os.WriteFile(a.aiImagePath(item.ID), raw, 0600) != nil {
		fail(w, 500, "图片文件保存失败")
		return
	}
	next[item.ID] = item
	a.store.state.AIImages = next
	if a.store.saveLocked() != nil {
		a.store.state.AIImages = old
		_ = os.Remove(a.aiImagePath(item.ID))
		fail(w, 500, "图片记录保存失败")
		return
	}
	for _, id := range garbage {
		if aiImageID.MatchString(id) {
			_ = os.Remove(a.aiImagePath(id))
		}
	}
	writeJSON(w, 201, item.AIImage)
}

func (a *App) aiGetImage(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	id := r.PathValue("image")
	if !aiImageID.MatchString(id) {
		fail(w, 404, "图片不存在")
		return
	}
	aiAdmin := !isCloudMode() && a.can(r, u, "ai.manage")
	a.store.mu.Lock()
	item, exists := a.store.state.AIImages[id]
	allowed := exists && item.ActorID == u.ID
	if exists && !allowed && aiAdmin {
		allowed = a.aiReferencedImagesLocked()[id]
	}
	a.store.mu.Unlock()
	if !allowed {
		fail(w, 404, "图片不存在或无权查看")
		return
	}
	file, err := os.Open(a.aiImagePath(id))
	if err != nil {
		fail(w, 404, "图片文件不存在")
		return
	}
	defer file.Close()
	w.Header().Set("Content-Type", item.ContentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-store")
	http.ServeContent(w, r, "image", item.Created, file)
}

func (a *App) aiDeleteDraftImage(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	id := r.PathValue("image")
	if !aiImageID.MatchString(id) {
		fail(w, 404, "图片不存在")
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	item, exists := a.store.state.AIImages[id]
	if !exists || item.ActorID != u.ID {
		fail(w, 404, "图片不存在或无权删除")
		return
	}
	if a.aiReferencedImagesLocked()[id] {
		fail(w, 409, "图片已发送，请通过删除所属问答清理")
		return
	}
	delete(a.store.state.AIImages, id)
	if a.store.saveLocked() != nil {
		a.store.state.AIImages[id] = item
		fail(w, 500, "图片删除失败")
		return
	}
	_ = os.Remove(a.aiImagePath(id))
	writeJSON(w, 200, map[string]bool{"deleted": true})
}

func (a *App) aiOwnedImages(actorID string, ids []string) ([]AIImage, error) {
	if len(ids) > aiMessageImageLimit {
		return nil, errors.New("每条消息最多附加 4 张图片")
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	images := []AIImage{}
	seen := map[string]bool{}
	for _, id := range ids {
		item, exists := a.store.state.AIImages[id]
		if !aiImageID.MatchString(id) || !exists || item.ActorID != actorID || seen[id] {
			return nil, errors.New("图片不存在、重复或不属于当前账号，请重新粘贴")
		}
		seen[id] = true
		images = append(images, item.AIImage)
	}
	return images, nil
}

func aiSameImages(left, right []AIImage) bool {
	if len(left) != len(right) {
		return false
	}
	for i := range left {
		if left[i].ID != right[i].ID {
			return false
		}
	}
	return true
}

func (a *App) aiResolveImageMessages(actorID string, messages []AIMessage) ([]AIMessage, error) {
	resolved := append([]AIMessage{}, messages...)
	total, count := int64(0), 0
	for i := range resolved {
		for _, item := range resolved[i].Images {
			a.store.mu.Lock()
			stored, exists := a.store.state.AIImages[item.ID]
			a.store.mu.Unlock()
			if !aiImageID.MatchString(item.ID) || !exists || stored.ActorID != actorID {
				return nil, errors.New("聊天图片已不可用，未调用模型，请重新粘贴")
			}
			file, err := os.Open(a.aiImagePath(item.ID))
			if err != nil {
				return nil, errors.New("聊天图片文件缺失，未调用模型，请重新粘贴")
			}
			raw, err := io.ReadAll(io.LimitReader(file, aiImageLimit+1))
			file.Close()
			if err != nil || int64(len(raw)) != stored.Size || len(raw) > aiImageLimit {
				return nil, errors.New("聊天图片读取失败，未调用模型")
			}
			total += int64(len(raw))
			count++
			if total > aiContextImageBytes || count > aiContextImageLimit {
				return nil, errors.New("本轮图片上下文过大，未调用模型")
			}
			resolved[i].ImageData = append(resolved[i].ImageData, "data:"+stored.ContentType+";base64,"+base64.StdEncoding.EncodeToString(raw))
		}
	}
	return resolved, nil
}

// 文本消息保持原格式，图片消息按聊天接口或 Responses 的多模态格式编码。
func aiWireMessages(messages []AIMessage, responses bool) []map[string]any {
	result := make([]map[string]any, 0, len(messages))
	for _, message := range messages {
		var content any = message.Content
		if len(message.ImageData) > 0 {
			textType, imageType := "text", "image_url"
			if responses {
				textType, imageType = "input_text", "input_image"
			}
			parts := []map[string]any{}
			if message.Content != "" {
				parts = append(parts, map[string]any{"type": textType, "text": message.Content})
			}
			for _, data := range message.ImageData {
				part := map[string]any{"type": imageType}
				if responses {
					part["image_url"] = data
					part["detail"] = "auto"
				} else {
					part["image_url"] = map[string]string{"url": data, "detail": "auto"}
				}
				parts = append(parts, part)
			}
			content = parts
		}
		result = append(result, map[string]any{"role": message.Role, "content": content})
	}
	return result
}
