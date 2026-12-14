// 作者：Lethe；创建日期：2026-11-20。
package app

import (
	"net/http"
	"strings"
	"testing"
)

// TestDockerCleanupValidation 不连接 SSH，验证权限、只读和不可逆数据卷确认。
func TestDockerCleanupValidation(t *testing.T) {
	a := testApp(t)
	a.store.state.Servers = []Server{{ID: "server", ReadOnly: true}}
	cookie := &http.Cookie{Name: "autoship_session", Value: "cleanup-test"}
	endpoint := "/api/servers/server/docker-cleanup"
	item := cleanupSelection{Kind: "volume", ID: "old-data", Fingerprint: strings.Repeat("a", 64)}
	for _, role := range []string{"viewer", "operator"} {
		setTestSession(a, cookie.Value, role)
		w := request(t, a, http.MethodPost, endpoint, map[string]any{"items": []cleanupSelection{item}, "confirmed": true, "volumesConfirmed": true}, cookie)
		if w.Code != 403 {
			t.Fatalf("%s 不应有默认清理权限：%d %s", role, w.Code, w.Body.String())
		}
	}
	setTestSession(a, cookie.Value, "admin")
	if w := request(t, a, http.MethodPost, endpoint, map[string]any{"items": []cleanupSelection{item}, "confirmed": true}, cookie); w.Code != 403 {
		t.Fatalf("只读服务器禁止清理：%d", w.Code)
	}
	a.store.state.Servers[0].ReadOnly = false
	for _, body := range []map[string]any{
		{"items": []cleanupSelection{item}, "confirmed": true},
		{"items": []cleanupSelection{}, "confirmed": true},
		{"items": []cleanupSelection{item}, "confirmed": false, "volumesConfirmed": true},
		{"items": []cleanupSelection{item, item}, "confirmed": true, "volumesConfirmed": true},
		{"items": []cleanupSelection{{Kind: "system", ID: "all", Fingerprint: item.Fingerprint}}, "confirmed": true},
		{"items": []cleanupSelection{{Kind: "container", ID: "--force", Fingerprint: item.Fingerprint}}, "confirmed": true},
	} {
		if w := request(t, a, http.MethodPost, endpoint, body, cookie); w.Code != 400 {
			t.Fatalf("错误清理参数应被拒绝：%d %s", w.Code, w.Body.String())
		}
	}
	if len(a.store.state.Tasks) != 0 {
		t.Fatal("校验失败不能创建远程任务")
	}
}

func TestDockerCleanupKeepsInterruptedTasksBlocking(t *testing.T) {
	a := testApp(t)
	for _, result := range []string{"", "unknown", "interrupted"} {
		if got := remoteTaskStatus("cleanup", result, nil); got != "interrupted" {
			t.Fatalf("清理缺少明确结果时不能记为成功：%s", got)
		}
	}
	a.store.state.Tasks = []Task{{ID: "cleanup", ServerID: "server", Kind: "cleanup", Status: "interrupted"}}
	if err := a.reserve(Task{ID: newID(), ServerID: "server", Kind: "jar", Status: "queued"}, ""); err == nil {
		t.Fatal("清理状态未确认前不能并发发布")
	}
}
