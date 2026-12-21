// 作者：Lethe；创建日期：2026-12-21。
package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestCommunityGoalAndImageUnlockBoundary(t *testing.T) {
	a := &App{store: &Store{dir: t.TempDir()}}
	now := time.Now()
	setCachedStars := func(stars int) {
		communityStarsCache.mu.Lock()
		communityStarsCache.repo = "alove77580/opsdeck"
		communityStarsCache.repoURL = "https://github.com/alove77580/opsdeck"
		communityStarsCache.stars = stars
		communityStarsCache.fetched = now
		communityStarsCache.mu.Unlock()
	}
	t.Cleanup(func() {
		communityStarsCache.mu.Lock()
		communityStarsCache.repo = ""
		communityStarsCache.repoURL = ""
		communityStarsCache.stars = 0
		communityStarsCache.fetched = time.Time{}
		communityStarsCache.mu.Unlock()
	})
	readPublic := func() map[string]any {
		t.Helper()
		w := httptest.NewRecorder()
		a.publicCommunityHTTP(w, httptest.NewRequest(http.MethodGet, "/api/public/community", nil))
		if w.Code != http.StatusOK {
			t.Fatalf("期望 200，实际 %d", w.Code)
		}
		var out map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	// 1. 默认目标 100，未达标时即使后台已设置图片也不能下发二维码。
	if err := a.saveCommunityConfig(communityConfig{TargetStars: 100, WechatGroupImage: "https://example.com/qr.png", WechatGroupHint: "扫码入群"}); err != nil {
		t.Fatal(err)
	}
	setCachedStars(4)
	locked := readPublic()
	if locked["targetStars"] != float64(100) || locked["currentStars"] != float64(4) || locked["unlocked"] != false || locked["hasGroupImage"] != true {
		t.Fatalf("未达标状态异常：%v", locked)
	}
	if _, exists := locked["wechatGroupImage"]; exists {
		t.Fatal("未达标时禁止泄露微信群图片")
	}

	// 2. 达标且已配置图片时正常公开。
	setCachedStars(100)
	unlocked := readPublic()
	if unlocked["unlocked"] != true || unlocked["wechatGroupImage"] != "https://example.com/qr.png" || unlocked["wechatGroupHint"] != "扫码入群" {
		t.Fatalf("已达标状态异常：%v", unlocked)
	}

	// 3. 达标但未配置图片时返回 unlocked=true, hasGroupImage=false。
	if err := a.saveCommunityConfig(communityConfig{TargetStars: 100}); err != nil {
		t.Fatal(err)
	}
	noImage := readPublic()
	if noImage["unlocked"] != true || noImage["hasGroupImage"] != false {
		t.Fatalf("空图片状态异常：%v", noImage)
	}

	// 4. 图片协议安全校验。
	for _, bad := range []string{"javascript:alert(1)", "http://example.com/qr.png", "data:image/svg+xml;base64,PHN2Zz4="} {
		if validCommunityImage(bad) {
			t.Fatalf("应拒绝不安全图片：%s", bad)
		}
	}
	for _, good := range []string{"", "https://example.com/qr.png", "data:image/png;base64,iVBORw0KGgo="} {
		if !validCommunityImage(good) {
			t.Fatalf("应允许安全图片：%s", good)
		}
	}

	// 5. 未授权访问管理接口应被拒绝。
	req := httptest.NewRequest(http.MethodPost, "/api/admin/commercial/community", bytes.NewBufferString(`{"targetStars":10}`))
	w := httptest.NewRecorder()
	a.adminCommunitySaveHTTP(w, req)
	if w.Code != http.StatusUnauthorized && w.Code != http.StatusForbidden {
		t.Fatalf("未授权管理请求应被拒绝，实际 %d", w.Code)
	}
}
