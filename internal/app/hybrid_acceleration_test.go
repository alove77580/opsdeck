// 作者：Lethe；创建日期：2026-12-14。
package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestLocalSyncServersAndCredentials(t *testing.T) {
	const token = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789"
	t.Setenv("AUTOSHIP_LOCAL_TOKEN", token)
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD_FILE", "")

	dataDir := t.TempDir()
	a, err := New(dataDir, t.TempDir())
	if err != nil {
		t.Fatalf("初始化本机引擎失败：%v", err)
	}
	defer a.Close()
	handler := a.Handler()

	doLocalReq := func(method, path string, body any) *httptest.ResponseRecorder {
		var rdr *bytes.Reader
		if body != nil {
			raw, _ := json.Marshal(body)
			rdr = bytes.NewReader(raw)
		} else {
			rdr = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, path, rdr)
		req.Header.Set("X-AutoShip-Request", "1")
		req.Header.Set("X-AutoShip-Local-Token", token)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	// 1. 首次同步远程服务器脱敏元信息
	rec := doLocalReq(http.MethodPost, "/api/local-sync/servers", map[string]any{
		"servers": []map[string]any{
			{
				"id":          "srv-1",
				"name":        "测试节点 A",
				"host":        "127.0.0.1",
				"port":        22,
				"username":    "deploy",
				"fingerprint": "SHA256:testfp",
				"backupDir":   "/data/backups",
				"jarDirs":     []string{"/opt/jars"},
				"production":  false,
				"readOnly":    false,
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("同步服务器元信息期望 200，实际 %d：%s", rec.Code, rec.Body.String())
	}
	var syncResp struct {
		Synced      int             `json:"synced"`
		Credentials map[string]bool `json:"credentials"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &syncResp); err != nil {
		t.Fatalf("解析同步响应失败：%v", err)
	}
	if syncResp.Synced != 1 || syncResp.Credentials["srv-1"] {
		t.Fatalf("首次同步应为 1 台且无本机凭据，实际：%+v", syncResp)
	}

	// 2. 尚未保存本机凭据时发起探测与终端预检应返回 428 LOCAL_CREDENTIALS_REQUIRED
	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/servers/srv-1/discover"},
		{http.MethodPost, "/api/servers/srv-1/test-connection"},
		{http.MethodPost, "/api/servers/srv-1/terminal/check"},
	} {
		rec = doLocalReq(tc.method, tc.path, map[string]any{})
		if rec.Code != http.StatusPreconditionRequired {
			t.Fatalf("%s %s 缺失本机凭据期望 428，实际 %d：%s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
		var errResp map[string]string
		if err := json.Unmarshal(rec.Body.Bytes(), &errResp); err != nil {
			t.Fatalf("解析 428 响应失败：%v", err)
		}
		if errResp["code"] != localCredentialsRequiredCode || errResp["serverId"] != "srv-1" {
			t.Fatalf("428 错误码或 serverId 不匹配：%v", errResp)
		}
	}

	// 3. 在本机加密保存 SSH 凭据
	rec = doLocalReq(http.MethodPost, "/api/local-sync/credentials/srv-1", map[string]any{
		"password": "unit-test-ssh-secret-value",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("保存本机凭据期望 200，实际 %d：%s", rec.Code, rec.Body.String())
	}
	srv, err := a.store.server("srv-1")
	if err != nil || srv.Secret == "" || !srv.HasCredentials {
		t.Fatalf("本机服务器应已保存加密 Secret，实际：err=%v, hasCred=%v", err, srv.HasCredentials)
	}
	savedSecret := srv.Secret

	// 4. 再次同步远程元信息（名称、端口变更），必须完整保留本机已加密 Secret
	rec = doLocalReq(http.MethodPost, "/api/local-sync/servers", map[string]any{
		"servers": []map[string]any{
			{
				"id":          "srv-1",
				"name":        "测试节点 A-已改名",
				"host":        "127.0.0.1",
				"port":        2222,
				"username":    "deploy",
				"fingerprint": "SHA256:testfp",
				"jarDirs":     []string{"/opt/jars-v2"},
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("二次同步期望 200，实际 %d：%s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &syncResp); err != nil {
		t.Fatalf("解析二次同步响应失败：%v", err)
	}
	if !syncResp.Credentials["srv-1"] {
		t.Fatalf("二次同步后本机凭据状态应保持为 true")
	}
	srvAfter, _ := a.store.server("srv-1")
	if srvAfter.Name != "测试节点 A-已改名" || srvAfter.Port != 2222 || srvAfter.Secret != savedSecret {
		t.Fatalf("二次同步应更新元信息并完整保留 Secret，实际：name=%s port=%d secretMatch=%v", srvAfter.Name, srvAfter.Port, srvAfter.Secret == savedSecret)
	}

	// 5. 查询凭据状态接口
	rec = doLocalReq(http.MethodGet, "/api/local-sync/credentials-status", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("查询凭据状态期望 200，实际 %d", rec.Code)
	}
	var statusResp struct {
		Credentials map[string]bool `json:"credentials"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &statusResp)
	if !statusResp.Credentials["srv-1"] {
		t.Fatalf("凭据状态应返回 srv-1=true，实际：%v", statusResp)
	}

	// 6. 清除本机凭据
	rec = doLocalReq(http.MethodPost, "/api/local-sync/credentials/srv-1", map[string]any{"clear": true})
	if rec.Code != http.StatusOK {
		t.Fatalf("清除本机凭据期望 200，实际 %d", rec.Code)
	}
	srvCleared, _ := a.store.server("srv-1")
	if srvCleared.Secret != "" || srvCleared.HasCredentials {
		t.Fatalf("清除后 Secret 应为空")
	}
}

func TestLocalSyncForbiddenInRemoteMode(t *testing.T) {
	t.Setenv("AUTOSHIP_LOCAL_TOKEN", "")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "RemoteTestPass#2026")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD_FILE", "")

	a, err := New(t.TempDir(), t.TempDir())
	if err != nil {
		t.Fatalf("初始化远程模式失败：%v", err)
	}
	defer a.Close()
	handler := a.Handler()

	// 登录远程管理员拿到合法 session cookie
	loginBody, _ := json.Marshal(map[string]string{"username": "admin", "password": "RemoteTestPass#2026"})
	req := httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewReader(loginBody))
	req.Header.Set("X-AutoShip-Request", "1")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("远程管理员登录失败：%d %s", rec.Code, rec.Body.String())
	}
	cookies := rec.Result().Cookies()

	// 非本机模式下访问 local-sync 接口即使携带管理员会话也必须返回 403
	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodPost, "/api/local-sync/servers", `{"servers":[]}`},
		{http.MethodPost, "/api/local-sync/credentials/srv-1", `{"password":"abc"}`},
		{http.MethodGet, "/api/local-sync/credentials-status", ``},
	} {
		r := httptest.NewRequest(tc.method, tc.path, bytes.NewBufferString(tc.body))
		r.Header.Set("X-AutoShip-Request", "1")
		r.Header.Set("Content-Type", "application/json")
		for _, c := range cookies {
			r.AddCookie(c)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != http.StatusForbidden {
			t.Fatalf("远程模式调用 %s %s 期望 403，实际 %d：%s", tc.method, tc.path, w.Code, w.Body.String())
		}
	}
}

func TestReportLocalTaskAuthzActorBindingAndIdempotency(t *testing.T) {
	t.Setenv("AUTOSHIP_LOCAL_TOKEN", "")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "RemoteTestPass#2026")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD_FILE", "")

	dataDir := t.TempDir()
	a, err := New(dataDir, t.TempDir())
	if err != nil {
		t.Fatalf("初始化远程实例失败：%v", err)
	}
	defer a.Close()
	handler := a.Handler()

	// 写入两台测试服务器
	a.store.mu.Lock()
	a.store.state.Servers = append(a.store.state.Servers,
		Server{ID: "srv-a", Name: "节点 A", Host: "10.0.0.1", Port: 22, Username: "root"},
		Server{ID: "srv-b", Name: "节点 B", Host: "10.0.0.2", Port: 22, Username: "root"},
	)
	if err := a.store.saveLocked(); err != nil {
		a.store.mu.Unlock()
		t.Fatal(err)
	}
	a.store.mu.Unlock()

	login := func(username, password string) []*http.Cookie {
		raw, _ := json.Marshal(map[string]string{"username": username, "password": password})
		req := httptest.NewRequest(http.MethodPost, "/api/login", bytes.NewReader(raw))
		req.Header.Set("X-AutoShip-Request", "1")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("登录 %s 失败：%d %s", username, rec.Code, rec.Body.String())
		}
		return rec.Result().Cookies()
	}

	adminCookies := login("admin", "RemoteTestPass#2026")

	// 创建一个无发布权限的账号 viewer1，用于验证无发布权限时返回 403
	createUserBody, _ := json.Marshal(map[string]any{
		"username": "viewer1",
		"name":     "只读观察员",
		"password": "ViewerPass#2026",
		"roleIds":  []string{},
	})
	req := httptest.NewRequest(http.MethodPost, "/api/users", bytes.NewReader(createUserBody))
	req.Header.Set("X-AutoShip-Request", "1")
	req.Header.Set("Content-Type", "application/json")
	for _, c := range adminCookies {
		req.AddCookie(c)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusCreated && rec.Code != http.StatusOK {
		t.Fatalf("创建只读账号失败：%d %s", rec.Code, rec.Body.String())
	}
	viewerCookies := login("viewer1", "ViewerPass#2026")

	reportReq := func(cookies []*http.Cookie, payload map[string]any) *httptest.ResponseRecorder {
		raw, _ := json.Marshal(payload)
		r := httptest.NewRequest(http.MethodPost, "/api/tasks/report-local", bytes.NewReader(raw))
		r.Header.Set("X-AutoShip-Request", "1")
		r.Header.Set("Content-Type", "application/json")
		for _, c := range cookies {
			r.AddCookie(c)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}

	// 1. 未登录返回 401
	w := reportReq(nil, map[string]any{"task": map[string]any{"id": "local-task-1", "serverId": "srv-a", "kind": "site"}})
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("未登录上报期望 401，实际 %d", w.Code)
	}

	// 2. 只读账号无发布权限返回 403
	w = reportReq(viewerCookies, map[string]any{"task": map[string]any{"id": "local-task-1", "serverId": "srv-a", "kind": "site"}})
	if w.Code != http.StatusForbidden {
		t.Fatalf("只读账号上报期望 403，实际 %d：%s", w.Code, w.Body.String())
	}

	// 3. 管理员上报：尝试伪造 Actor 为 "fake-boss"，后端必须强制覆写为当前登录用户 "admin"
	t1 := time.Now().UTC().Add(-2 * time.Second).Truncate(time.Second)
	w = reportReq(adminCookies, map[string]any{
		"task": map[string]any{
			"id":         "local-task-1",
			"serverId":   "srv-a",
			"kind":       "site",
			"target":     "site-demo",
			"targetName": "演示站点",
			"status":     "running",
			"actor":      "fake-boss",
			"actorId":    "fake-id",
			"actorName":  "伪造操作人",
			"created":    t1,
		},
		"events": []map[string]any{
			{"at": t1, "message": "本机直连开始上传前端包"},
		},
	})
	if w.Code != http.StatusOK {
		t.Fatalf("首次上报期望 200，实际 %d：%s", w.Code, w.Body.String())
	}

	// 4. 跨服务器同 ID 上报必须被拦截（409）
	w = reportReq(adminCookies, map[string]any{
		"task": map[string]any{
			"id":       "local-task-1",
			"serverId": "srv-b",
			"kind":     "site",
			"status":   "succeeded",
		},
	})
	if w.Code != http.StatusConflict {
		t.Fatalf("跨服务器覆盖同 ID 任务期望 409，实际 %d：%s", w.Code, w.Body.String())
	}

	// 5. 幂等 upsert 更新为终态并追加完整步骤日志与备份路径
	t2 := time.Now().UTC().Truncate(time.Second)
	w = reportReq(adminCookies, map[string]any{
		"task": map[string]any{
			"id":         "local-task-1",
			"serverId":   "srv-a",
			"kind":       "site",
			"target":     "site-demo",
			"targetName": "演示站点",
			"backupPath": "/data/backups/site-demo-20261214",
			"status":     "succeeded",
			"finished":   t2,
		},
		"events": []map[string]any{
			{"at": t1, "message": "本机直连开始上传前端包"},
			{"at": t2, "message": "发布完成并已备份旧版"},
		},
	})
	if w.Code != http.StatusOK {
		t.Fatalf("终态幂等更新期望 200，实际 %d：%s", w.Code, w.Body.String())
	}

	// 6. 验证远程任务列表与详情可完整查询，且 task-events 文件已落盘，操作人强制为 admin
	listReq := httptest.NewRequest(http.MethodGet, "/api/tasks?summary=1", nil)
	for _, c := range adminCookies {
		listReq.AddCookie(c)
	}
	listRec := httptest.NewRecorder()
	handler.ServeHTTP(listRec, listReq)
	if listRec.Code != http.StatusOK {
		t.Fatalf("查询任务列表失败：%d", listRec.Code)
	}
	var tasks []Task
	if err := json.Unmarshal(listRec.Body.Bytes(), &tasks); err != nil {
		t.Fatalf("解析任务列表失败：%v", err)
	}
	if len(tasks) != 1 || tasks[0].ID != "local-task-1" || tasks[0].Status != "succeeded" || tasks[0].Actor != "admin" {
		t.Fatalf("任务列表结果不符合预期：%+v", tasks)
	}

	detailReq := httptest.NewRequest(http.MethodGet, "/api/tasks/local-task-1", nil)
	for _, c := range adminCookies {
		detailReq.AddCookie(c)
	}
	detailRec := httptest.NewRecorder()
	handler.ServeHTTP(detailRec, detailReq)
	if detailRec.Code != http.StatusOK {
		t.Fatalf("查询任务详情失败：%d", detailRec.Code)
	}
	var detail Task
	if err := json.Unmarshal(detailRec.Body.Bytes(), &detail); err != nil {
		t.Fatalf("解析任务详情失败：%v", err)
	}
	if detail.Actor != "admin" || detail.ActorName == "伪造操作人" {
		t.Fatalf("防伪造操作人失败：actor=%s actorName=%s", detail.Actor, detail.ActorName)
	}
	if detail.BackupPath != "/data/backups/site-demo-20261214" || len(detail.Events) != 2 {
		t.Fatalf("任务详情备份路径或步骤日志不完整：backup=%s events=%d", detail.BackupPath, len(detail.Events))
	}
	if _, err := os.Stat(filepath.Join(dataDir, "task-events", "local-task-1.jsonl")); err != nil {
		t.Fatalf("task-events 审计日志文件未落盘：%v", err)
	}
}
