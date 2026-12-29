// 作者：Lethe；创建日期：2026-10-30。
package app

import (
	"encoding/json"
	"testing"
)

func TestAdminAccountMemorySettings(t *testing.T) {
	a := testApp(t)
	owner := a.store.state.Users[0]
	a.store.state.Users = append(a.store.state.Users, User{ID: "memory-reader", Username: "memory_reader", Role: "viewer", PasswordHash: owner.PasswordHash})
	if err := a.importLegacyAccount(a.store.state.Users[len(a.store.state.Users)-1]); err != nil {
		t.Fatal(err)
	}
	a.store.state.AIMemorySettings = map[string]AIMemorySettings{"memory-reader": {Capture: false, Recall: false}}
	admin := loginCookie(t, a, owner.Username, "test-only-initial-password")
	reader := loginCookie(t, a, "memory_reader", "test-only-initial-password")
	for _, cookie := range []struct {
		name  string
		admin bool
	}{{"匿名", false}, {"普通账号", false}, {"管理员", true}} {
		var wcode int
		if cookie.name == "匿名" {
			wcode = request(t, a, "GET", "/api/ai/memory-settings", nil, nil).Code
		} else if cookie.admin {
			wcode = request(t, a, "GET", "/api/ai/memory-settings", nil, admin).Code
		} else {
			wcode = request(t, a, "GET", "/api/ai/memory-settings", nil, reader).Code
		}
		expected := 403
		if cookie.name == "匿名" {
			expected = 401
		}
		if cookie.admin {
			expected = 200
		}
		if wcode != expected {
			t.Fatalf("%s 读取开关得到 %d，预期 %d", cookie.name, wcode, expected)
		}
	}
	if w := request(t, a, "POST", "/api/ai/memory-settings", map[string]any{"actorId": owner.ID, "capture": true}, reader); w.Code != 403 {
		t.Fatalf("普通账号越权：%d %s", w.Code, w.Body.String())
	}
	if w := request(t, a, "POST", "/api/ai/memory-settings", map[string]any{"actorId": "missing", "capture": true}, admin); w.Code != 404 {
		t.Fatalf("不存在的账号：%d", w.Code)
	}
	w := request(t, a, "POST", "/api/ai/memory-settings", map[string]any{"actorId": "memory-reader", "capture": true}, admin)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	// 管理员只更新提取开关，目标账号关闭的召回状态和管理员自己的设置必须保留。
	saved := a.aiMemorySettingsLocked("memory-reader")
	if !saved.Capture || saved.Recall || a.aiMemorySettingsLocked(owner.ID).Capture {
		t.Fatal("跨账号更新覆盖了其他设置")
	}
	var mine struct {
		Settings AIMemorySettings `json:"settings"`
	}
	w = request(t, a, "GET", "/api/ai/memories", nil, reader)
	if err := json.Unmarshal(w.Body.Bytes(), &mine); err != nil || !mine.Settings.Capture || mine.Settings.Recall {
		t.Fatal("目标账号未读到管理员更新的状态", w.Body.String())
	}
	w = request(t, a, "POST", "/api/ai/memory-settings", map[string]any{"recall": true}, reader)
	if w.Code != 200 || !a.aiMemorySettingsLocked("memory-reader").Capture {
		t.Fatal("本人修改召回时覆盖了提取开关")
	}
	reloaded, err := New(a.store.dir, t.TempDir())
	if err == nil {
		t.Cleanup(func() { _ = reloaded.Close() })
	}
	if err != nil {
		t.Fatal(err)
	}
	if !reloaded.aiMemorySettingsLocked("memory-reader").Capture {
		t.Fatal("管理员更新未持久化")
	}
}
