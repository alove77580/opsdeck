//go:build commercial

package app

import (
	"encoding/json"
	"testing"
)

func TestClientAnnouncementFlow(t *testing.T) {
	a, _, adminCookies := newCommercialTestApp(t, true)
	h := a.Handler()

	// 初始无客户端弹窗公告
	rr := doCommercialJSON(t, h, "GET", "/api/announcements/client-latest", nil, nil)
	if rr.Code != 200 {
		t.Fatalf("GET client-latest 失败: status=%d body=%s", rr.Code, rr.Body.String())
	}
	var emptyResp struct {
		Item *Announcement `json:"item"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &emptyResp); err != nil {
		t.Fatalf("解析响应失败: %v", err)
	}
	if emptyResp.Item != nil {
		t.Fatalf("初始应无客户端弹窗公告，实际: %+v", emptyResp.Item)
	}

	// 1. 默认创建公告：clientPopup 应为 false，不会出现在 client-latest
	rr = doCommercialJSON(t, h, "POST", "/api/admin/commercial/announcements", map[string]any{
		"title":   "仅官网公告",
		"content": "官网弹窗内容",
	}, adminCookies)
	if rr.Code != 201 {
		t.Fatalf("创建官网公告失败: status=%d body=%s", rr.Code, rr.Body.String())
	}
	var webResp struct {
		Item Announcement `json:"item"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &webResp); err != nil {
		t.Fatalf("解析创建响应失败: %v", err)
	}
	if webResp.Item.ClientPopup {
		t.Fatalf("未传 clientPopup 时默认应为 false")
	}
	if !webResp.Item.Popup {
		t.Fatalf("未传 popup 时默认应保持 true")
	}

	// 2. 草稿态客户端公告：不应出现在 client-latest
	publishedFalse := false
	clientTrue := true
	popupFalse := false
	rr = doCommercialJSON(t, h, "POST", "/api/admin/commercial/announcements", map[string]any{
		"title":       "草稿客户端公告",
		"content":     "尚未发布",
		"category":    "important",
		"popup":       popupFalse,
		"clientPopup": clientTrue,
		"published":   publishedFalse,
	}, adminCookies)
	if rr.Code != 201 {
		t.Fatalf("创建草稿客户端公告失败: status=%d body=%s", rr.Code, rr.Body.String())
	}
	var draftResp struct {
		Item Announcement `json:"item"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &draftResp); err != nil {
		t.Fatalf("解析草稿响应失败: %v", err)
	}

	rr = doCommercialJSON(t, h, "GET", "/api/announcements/client-latest", nil, nil)
	if rr.Code != 200 {
		t.Fatalf("GET client-latest 失败: %d", rr.Code)
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &emptyResp); err != nil {
		t.Fatalf("解析响应失败: %v", err)
	}
	if emptyResp.Item != nil {
		t.Fatalf("官网公告和草稿客户端公告都不应出现在 client-latest，实际: %+v", emptyResp.Item)
	}

	// 3. PATCH 发布草稿客户端公告：应出现在 client-latest，且官网 /api/announcements/latest 不受影响
	rr = doCommercialJSON(t, h, "PATCH", "/api/admin/commercial/announcements/"+draftResp.Item.ID, map[string]any{
		"published": true,
	}, adminCookies)
	if rr.Code != 200 {
		t.Fatalf("发布客户端公告失败: status=%d body=%s", rr.Code, rr.Body.String())
	}

	rr = doCommercialJSON(t, h, "GET", "/api/announcements/client-latest", nil, nil)
	if rr.Code != 200 {
		t.Fatalf("GET client-latest 失败: %d", rr.Code)
	}
	if cc := rr.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("client-latest 应设置 Cache-Control: no-store，实际: %q", cc)
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &emptyResp); err != nil {
		t.Fatalf("解析 client-latest 失败: %v", err)
	}
	if emptyResp.Item == nil || emptyResp.Item.ID != draftResp.Item.ID {
		t.Fatalf("期望返回 %s，实际: %+v", draftResp.Item.ID, emptyResp.Item)
	}

	rr = doCommercialJSON(t, h, "GET", "/api/announcements/latest", nil, nil)
	if rr.Code != 200 {
		t.Fatalf("GET latest 失败: %d", rr.Code)
	}
	var latestWeb struct {
		Item *Announcement `json:"item"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &latestWeb); err != nil {
		t.Fatalf("解析 latest 失败: %v", err)
	}
	if latestWeb.Item == nil || latestWeb.Item.ID != webResp.Item.ID {
		t.Fatalf("官网 latest 应仍为 %s，实际: %+v", webResp.Item.ID, latestWeb.Item)
	}

	// 4. PATCH 关闭 clientPopup：client-latest 重新变空
	rr = doCommercialJSON(t, h, "PATCH", "/api/admin/commercial/announcements/"+draftResp.Item.ID, map[string]any{
		"clientPopup": false,
	}, adminCookies)
	if rr.Code != 200 {
		t.Fatalf("关闭 clientPopup 失败: status=%d body=%s", rr.Code, rr.Body.String())
	}
	rr = doCommercialJSON(t, h, "GET", "/api/announcements/client-latest", nil, nil)
	if err := json.Unmarshal(rr.Body.Bytes(), &emptyResp); err != nil {
		t.Fatalf("解析 client-latest 失败: %v", err)
	}
	if emptyResp.Item != nil {
		t.Fatalf("关闭 clientPopup 后应返回 nil，实际: %+v", emptyResp.Item)
	}
}
