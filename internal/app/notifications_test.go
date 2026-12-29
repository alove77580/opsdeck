// 作者：Lethe；创建日期：2026-10-21。
package app

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func testNotificationChannel(t *testing.T, a *App, kind, endpoint string) NotificationChannel {
	t.Helper()
	secret, err := a.store.encrypt(Credentials{Password: payload(NotificationConfig{Endpoint: endpoint})})
	if err != nil {
		t.Fatal(err)
	}
	return NotificationChannel{ID: newID(), Name: "测试渠道", Kind: kind, Secret: secret, Enabled: true, OnSuccess: true, OnFailure: true}
}

func TestNotificationConfigPermissionEncryptionAndPreservation(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	a := testApp(t)
	admin := loginCookie(t, a, "admin", "test-only-initial-password")
	if w := request(t, a, "GET", "/api/notifications", nil, nil); w.Code != 401 {
		t.Fatal(w.Code)
	}
	viewer := &http.Cookie{Name: "autoship_session", Value: "notification-viewer"}
	setTestSession(a, viewer.Value, "viewer")
	for _, method := range []string{"GET", "POST", "DELETE"} {
		path := "/api/notifications"
		if method == "DELETE" {
			path += "/missing"
		}
		if w := request(t, a, method, path, nil, viewer); w.Code != 403 {
			t.Fatal(method, w.Code)
		}
	}
	if w := request(t, a, "POST", "/api/notifications/missing/test", nil, viewer); w.Code != 403 {
		t.Fatal(w.Code)
	}
	in := map[string]any{"name": "发布提醒", "kind": "webhook", "enabled": true, "onSuccess": true, "onFailure": true, "config": NotificationConfig{Endpoint: "https://example.invalid/push?key=test-only-endpoint-key", Headers: map[string]string{"Authorization": "Bearer test-only-header-key"}}}
	w := request(t, a, "POST", "/api/notifications", in, admin)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	var saved NotificationChannel
	if json.Unmarshal(w.Body.Bytes(), &saved) != nil || !saved.HasConfig || saved.Secret != "" {
		t.Fatal(w.Body.String())
	}
	configFile, err := os.ReadFile(filepath.Join(a.store.dir, "state.json"))
	if err != nil || strings.Contains(string(configFile), "test-only-endpoint-key") || strings.Contains(string(configFile), "test-only-header-key") {
		t.Fatal("连接资料未加密", err)
	}
	w = request(t, a, "GET", "/api/notifications", nil, admin)
	if strings.Contains(w.Body.String(), "test-only-") || strings.Contains(w.Body.String(), "secret") {
		t.Fatal("接口回显了连接凭据", w.Body.String())
	}
	delete(in, "config")
	in["id"] = saved.ID
	in["enabled"] = false
	if w := request(t, a, "POST", "/api/notifications", in, admin); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	config, err := a.store.notificationConfig(a.notificationSnapshot()[0])
	if err != nil || config.Headers["Authorization"] != "Bearer test-only-header-key" {
		t.Fatal("修改开关丢失连接配置", err)
	}
	in["kind"] = "bark"
	if w := request(t, a, "POST", "/api/notifications", in, admin); w.Code != 400 {
		t.Fatal("切换协议时不应保留旧配置", w.Code)
	}
	if w := request(t, a, "DELETE", "/api/notifications/"+saved.ID, nil, admin); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if len(a.notificationSnapshot()) != 0 {
		t.Fatal("删除失败")
	}
}

func TestNotificationProtocolsAndBusinessResponses(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	now := time.Unix(1700000000, 0)
	for _, kind := range []string{"bark", "webhook", "wecom", "serverchan", "dingtalk", "feishu"} {
		t.Run(kind, func(t *testing.T) {
			config := NotificationConfig{Endpoint: "https://example.invalid/push?key=test-only", SigningSecret: "test-only-signing-secret"}
			req, err := notificationRequest(context.Background(), config, kind, "测试标题", "测试正文", map[string]any{"status": "failed"}, now)
			if err != nil || req.Method != "POST" {
				t.Fatal(err)
			}
			raw, _ := io.ReadAll(req.Body)
			if kind == "serverchan" {
				req.Body = io.NopCloser(strings.NewReader(string(raw)))
				if req.ParseForm() != nil || req.Form.Get("desp") != "测试正文" || req.Form.Get("title") != "测试标题" {
					t.Fatal(string(raw))
				}
			} else {
				var message map[string]any
				if json.Unmarshal(raw, &message) != nil {
					t.Fatal(string(raw))
				}
				switch kind {
				case "bark":
					if message["title"] != "测试标题" || message["body"] != "测试正文" {
						t.Fatal(message)
					}
				case "webhook":
					if message["data"].(map[string]any)["status"] != "failed" {
						t.Fatal(message)
					}
				case "wecom", "dingtalk":
					if message["text"].(map[string]any)["content"] != "测试正文" {
						t.Fatal(message)
					}
				case "feishu":
					mac := hmac.New(sha256.New, []byte("1700000000\ntest-only-signing-secret"))
					if message["timestamp"] != "1700000000" || message["sign"] != base64.StdEncoding.EncodeToString(mac.Sum(nil)) || message["content"].(map[string]any)["text"] != "测试正文" {
						t.Fatal(message)
					}
				}
			}
			if kind == "dingtalk" {
				mac := hmac.New(sha256.New, []byte(config.SigningSecret))
				_, _ = mac.Write([]byte("1700000000000\ntest-only-signing-secret"))
				if req.URL.Query().Get("timestamp") != "1700000000000" || req.URL.Query().Get("sign") != base64.StdEncoding.EncodeToString(mac.Sum(nil)) {
					t.Fatal("钉钉签名不匹配")
				}
			}
			code := `{"code":0}`
			if kind == "bark" {
				code = `{"code":200}`
			}
			if kind == "wecom" || kind == "dingtalk" {
				code = `{"errcode":0}`
			}
			if notificationResponse(kind, []byte(code)) != nil {
				t.Fatal("成功响应未识别")
			}
			if kind != "webhook" && (notificationResponse(kind, []byte(`{"code":100,"errcode":100,"msg":"test-only-secret"}`)) == nil || notificationResponse(kind, []byte(`{}`)) == nil || notificationResponse(kind, []byte(`{"code":null,"errcode":null}`)) == nil) {
				t.Fatal("异常响应误报成功")
			}
		})
	}
	if notificationResponse("feishu", []byte(`{"StatusCode":0}`)) != nil {
		t.Fatal("飞书兼容响应未识别")
	}
}

func TestNotificationFailureIsolationAndEventSelection(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	a := testApp(t)
	var hits atomic.Int32
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.URL.Path == "/fail" {
			w.WriteHeader(500)
			_, _ = io.WriteString(w, "test-only-secret")
			return
		}
		w.WriteHeader(204)
	}))
	defer sink.Close()
	channel := testNotificationChannel(t, a, "webhook", sink.URL+"/fail")
	channel.OnSuccess = false
	a.store.state.Notifications = []NotificationChannel{channel}
	started := time.Now().Add(-90 * time.Second)
	finished := started.Add(60 * time.Second)
	task := Task{ID: "notify-failure", Kind: "jar", Status: "failed", Created: started, Finished: &finished, Events: []Event{{Message: "发布失败摘要"}}}
	a.store.state.Tasks = []Task{task}
	a.notifyTask(task, []NotificationChannel{channel})
	got, _ := a.task(task.ID)
	if hits.Load() != 1 || got.Status != "failed" || !got.Finished.Equal(finished) || len(got.Events) != 2 || strings.Contains(got.Events[1].Message, "test-only-secret") {
		t.Fatal("通知影响了任务结果或泄漏远端原文", got)
	}
	task.Status = "succeeded"
	a.notifyTask(task, []NotificationChannel{channel})
	channel.Enabled = false
	task.Status = "failed"
	a.notifyTask(task, []NotificationChannel{channel})
	if hits.Load() != 1 {
		t.Fatal("未按开关和成功/失败条件过滤")
	}
	channel.Enabled = true
	channel.Secret = testNotificationChannel(t, a, "webhook", sink.URL+"/ok").Secret
	a.notifyTask(task, []NotificationChannel{channel})
	if hits.Load() != 2 {
		t.Fatal("未发送失败通知")
	}
	channel.OnSuccess = true
	task.Status = "restored"
	a.notifyTask(task, []NotificationChannel{channel})
	if hits.Load() != 2 {
		t.Fatal("原发布记录的恢复标记重复触发通知")
	}
	// 恢复原任务状态时，耗时仍属于最初的发布，而非之后的恢复操作。
	a.store.state.Notifications = nil
	a.finish(task.ID, "restored", "恢复完成")
	got, _ = a.task(task.ID)
	if !got.Finished.Equal(finished) {
		t.Fatal("恢复改写了原任务结束时间")
	}
}

func TestNotificationRedirectAndCancellation(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	a := testApp(t)
	var leaked atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { leaked.Add(1) }))
	defer target.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, target.URL, 307) }))
	defer redirect.Close()
	channel := testNotificationChannel(t, a, "webhook", redirect.URL)
	if a.sendNotification(context.Background(), channel, "标题", "正文", nil) == nil || leaked.Load() != 0 {
		t.Fatal("认证请求跟随了重定向")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if a.sendNotification(ctx, channel, "标题", "正文", nil) == nil {
		t.Fatal("取消发送未生效")
	}
}

func TestFinishDispatchesSavedResultOnce(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	a := testApp(t)
	received := make(chan map[string]any, 4)
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var message map[string]any
		if json.NewDecoder(r.Body).Decode(&message) == nil {
			received <- message
		}
		w.WriteHeader(204)
	}))
	defer sink.Close()
	channel := testNotificationChannel(t, a, "webhook", sink.URL)
	a.store.state.Notifications = []NotificationChannel{channel}
	task := Task{ID: "finish-dispatch", Kind: "jar", Status: "running", ServerName: "本地测试", TargetName: "测试应用", Actor: "admin", Created: time.Now().Add(-2 * time.Minute)}
	a.store.state.Tasks = []Task{task}
	a.finish(task.ID, "failed", "连接失败，未修改目标")
	select {
	case message := <-received:
		data, ok := message["data"].(map[string]any)
		if !ok || data["status"] != "failed" || data["taskId"] != task.ID || data["durationSeconds"].(float64) < 120 || !strings.Contains(message["body"].(string), "连接失败") {
			t.Fatal(message)
		}
		stored, err := a.task(task.ID)
		if err != nil || stored.Status != "failed" || stored.Finished == nil {
			t.Fatal("通知早于结果保存", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("finish 未触发发布通知")
	}
	a.finish(task.ID, "failed", "")
	select {
	case <-received:
		t.Fatal("同一结果重复推送")
	case <-time.After(100 * time.Millisecond):
	}
}

// TestNotificationUsesCurrentSiteNote 验证共用正文带备注，且不会混用其他服务器或非网站任务的备注。
func TestNotificationUsesCurrentSiteNote(t *testing.T) {
	t.Setenv("AUTOSHIP_ALLOWED_URL_CIDRS", "127.0.0.0/8,::1/128")
	a := testApp(t)
	received := make(chan map[string]any, 1)
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var message map[string]any
		if err := json.NewDecoder(r.Body).Decode(&message); err != nil {
			t.Error(err)
		} else {
			received <- message
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer sink.Close()
	channel := testNotificationChannel(t, a, "webhook", sink.URL)
	a.store.state.SiteNotes = map[string]map[string]string{
		"server-a": {"site-id": " 路衍测试后管 "},
		"server-b": {"site-id": "另一个服务器的网站"},
	}
	for _, tc := range []struct {
		name, kind, status, server, target, originalKind, originalServer, originalTarget, wantNote string
	}{
		{name: "发布成功", kind: "site", status: "succeeded", server: "server-a", target: "site-id", wantNote: "路衍测试后管"},
		{name: "发布失败", kind: "site", status: "failed", server: "server-a", target: "site-id", wantNote: "路衍测试后管"},
		{name: "自动恢复", kind: "site", status: "rolled_back", server: "server-a", target: "site-id", wantNote: "路衍测试后管"},
		{name: "中断待核对", kind: "site", status: "interrupted", server: "server-a", target: "site-id", wantNote: "路衍测试后管"},
		{name: "网站恢复", kind: "rollback", status: "succeeded", server: "server-a", target: "site-id", originalKind: "site", originalServer: "server-a", originalTarget: "site-id", wantNote: "路衍测试后管"},
		{name: "服务器隔离", kind: "site", status: "succeeded", server: "server-b", target: "site-id", wantNote: "另一个服务器的网站"},
		{name: "没有备注", kind: "site", status: "succeeded", server: "server-a", target: "unmarked"},
		{name: "后端任务不套网站备注", kind: "jar", status: "succeeded", server: "server-a", target: "site-id"},
		{name: "后端恢复不套网站备注", kind: "rollback", status: "succeeded", server: "server-a", target: "site-id", originalKind: "jar", originalServer: "server-a", originalTarget: "site-id"},
		{name: "恢复任务拒绝跨服务器关联", kind: "rollback", status: "succeeded", server: "server-a", target: "site-id", originalKind: "site", originalServer: "server-b", originalTarget: "site-id"},
		{name: "恢复任务拒绝目标不匹配", kind: "rollback", status: "succeeded", server: "server-a", target: "site-id", originalKind: "site", originalServer: "server-a", originalTarget: "other-site"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a.store.state.Tasks = []Task{{ID: "original", Kind: tc.originalKind, ServerID: tc.originalServer, Target: tc.originalTarget}}
			task := Task{ID: "notification-test", Kind: tc.kind, Status: tc.status, ServerID: tc.server, Target: tc.target, TargetName: "site.example", OriginalTask: "original", SiteNote: "任务中已过期的备注"}
			a.notifyTask(task, []NotificationChannel{channel})
			select {
			case message := <-received:
				wantDisplay := task.TargetName
				if tc.wantNote != "" {
					wantDisplay = tc.wantNote + "（" + task.TargetName + "）"
				}
				if !strings.Contains(message["body"].(string), "\n目标："+wantDisplay+"\n") {
					t.Fatal(message["body"])
				}
				data := message["data"].(map[string]any)
				if data["target"] != task.TargetName || data["siteNote"] != tc.wantNote || data["targetDisplay"] != wantDisplay {
					t.Fatal(data)
				}
			case <-time.After(time.Second):
				t.Fatal("未生成通知")
			}
		})
	}
}
