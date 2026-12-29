// 作者：Lethe；创建日期：2026-11-04。
package app

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func readFile(t *testing.T, path string) string {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func addTestTask(t *testing.T, a *App, message string) string {
	t.Helper()
	id := newID()
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	a.store.state.Tasks = append(a.store.state.Tasks, Task{ID: id, Kind: "site", Status: "succeeded", Created: time.Now(), Events: []Event{{At: time.Now(), Message: message}}})
	if err := a.store.saveLocked(); err != nil {
		t.Fatal(err)
	}
	return id
}

// TestTaskEventsStoredSeparately 验证步骤日志写入独立文件，追加日志不重写 state.json，重启后完整恢复。
func TestTaskEventsStoredSeparately(t *testing.T) {
	a := testApp(t)
	id := addTestTask(t, a, "第一条步骤日志")
	statePath := filepath.Join(a.store.dir, "state.json")
	before := readFile(t, statePath)
	if strings.Contains(before, "第一条步骤日志") {
		t.Fatal("步骤日志仍写入 state.json")
	}
	a.event(id, "第二条步骤日志")
	if readFile(t, statePath) != before {
		t.Fatal("追加步骤日志不应重写 state.json")
	}
	if lines := strings.Count(readFile(t, a.store.taskEventPath(id)), "\n"); lines != 2 {
		t.Fatalf("日志文件应有 2 行，实际 %d", lines)
	}
	reopened, err := OpenStore(a.store.dir)
	if err != nil {
		t.Fatal(err)
	}
	events := reopened.state.Tasks[0].Events
	if len(events) != 2 || events[0].Message != "第一条步骤日志" || events[1].Message != "第二条步骤日志" {
		t.Fatalf("重启后日志不完整：%+v", events)
	}
}

// TestTaskEventsLegacyMigrationAndRecovery 验证旧版内嵌日志迁出、半行容错及孤立文件清理。
func TestTaskEventsLegacyMigrationAndRecovery(t *testing.T) {
	a := testApp(t)
	dir := a.store.dir
	id := newID()
	legacy := a.store.state
	legacy.Tasks = []Task{{ID: id, Kind: "jar", Status: "succeeded", Events: []Event{{At: time.Now(), Message: "旧版日志一"}, {At: time.Now(), Message: "旧版日志二"}}}}
	raw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "state.json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	orphan := filepath.Join(dir, taskEventDir, newID()+".jsonl")
	if err = os.WriteFile(orphan, []byte("{}\n"), 0600); err != nil {
		t.Fatal(err)
	}
	s, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(s.state.Tasks[0].Events) != 2 || strings.Contains(readFile(t, filepath.Join(dir, "state.json")), "旧版日志") {
		t.Fatal("旧版日志未迁出 state.json")
	}
	if _, err = os.Stat(orphan); !os.IsNotExist(err) {
		t.Fatal("不属于任何任务的日志文件未清理")
	}
	// 模拟追加时中断留下的半行：读取时跳过，下次保存整体重写为完整文件。
	f, err := os.OpenFile(s.taskEventPath(id), os.O_WRONLY|os.O_APPEND, 0600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = f.WriteString(`{"at":"20`); err != nil {
		t.Fatal(err)
	}
	f.Close()
	s, err = OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	events, clean, err := readTaskEvents(s.taskEventPath(id))
	if err != nil || !clean || len(events) != 2 || len(s.state.Tasks[0].Events) != 2 {
		t.Fatalf("半行日志未恢复：clean=%v events=%d err=%v", clean, len(events), err)
	}
}

// TestTaskEventsKeepLatest 验证超过上限后只保留最新日志，文件与内存一致。
func TestTaskEventsKeepLatest(t *testing.T) {
	a := testApp(t)
	id := addTestTask(t, a, "起始")
	for i := 0; i < maxTaskEvents+10; i++ {
		a.event(id, fmt.Sprintf("步骤 %d", i))
	}
	reopened, err := OpenStore(a.store.dir)
	if err != nil {
		t.Fatal(err)
	}
	events := reopened.state.Tasks[0].Events
	if len(events) != maxTaskEvents || events[len(events)-1].Message != fmt.Sprintf("步骤 %d", maxTaskEvents+9) {
		t.Fatalf("日志条数 %d，末条 %q", len(events), events[len(events)-1].Message)
	}
}

func reopenApp(t *testing.T, a *App) *App {
	t.Helper()
	next, err := New(a.store.dir, a.webDir)
	if err == nil {
		t.Cleanup(func() { _ = next.Close() })
	}
	if err != nil {
		t.Fatal(err)
	}
	return next
}

// TestSessionSurvivesRestart 验证重启后会话保持，文件不含原始令牌，退出和重置密码后会话失效。
func TestSessionSurvivesRestart(t *testing.T) {
	a := testApp(t)
	cookie := loginCookie(t, a, "admin", "test-only-initial-password")
	if strings.Contains(readFile(t, a.sessionsPath()), cookie.Value) {
		t.Fatal("会话文件保存了原始令牌")
	}
	a = reopenApp(t, a)
	if w := request(t, a, "GET", "/api/me", nil, cookie); w.Code != 200 {
		t.Fatal("重启后会话丢失", w.Code)
	}
	if w := request(t, a, "POST", "/api/logout", nil, cookie); w.Code != 200 {
		t.Fatal(w.Code)
	}
	a = reopenApp(t, a)
	if w := request(t, a, "GET", "/api/me", nil, cookie); w.Code != 401 {
		t.Fatal("退出后的会话在重启后复活", w.Code)
	}
	// 直接修改密码哈希，模拟重置密码时撤销会话写盘失败的情况。
	cookie = loginCookie(t, a, "admin", "test-only-initial-password")
	a.store.mu.Lock()
	a.store.state.Users[0].PasswordHash += "x"
	if err := a.store.saveLocked(); err != nil {
		t.Fatal(err)
	}
	a.store.mu.Unlock()
	a = reopenApp(t, a)
	if w := request(t, a, "GET", "/api/me", nil, cookie); w.Code != 401 {
		t.Fatal("密码变更后旧会话仍可用", w.Code)
	}
}

func loginFrom(a *App, remote, forwarded, username, password string) int {
	body, _ := json.Marshal(map[string]string{"username": username, "password": password})
	r := httptest.NewRequest("POST", "/api/login", bytes.NewReader(body))
	r.Header.Set("X-AutoShip-Request", "1")
	r.RemoteAddr = remote
	if forwarded != "" {
		r.Header.Set("X-Forwarded-For", forwarded)
	}
	w := httptest.NewRecorder()
	a.Handler().ServeHTTP(w, r)
	return w.Code
}

// TestLoginLimitBehindProxy 验证经反向代理时，他人输错密码不会锁住其他账号或其他来源。
func TestLoginLimitBehindProxy(t *testing.T) {
	a := testApp(t)
	const proxy = "127.0.0.1:50000"
	for i := 0; i < loginAccountLimit; i++ {
		if code := loginFrom(a, proxy, "203.0.113.5", "someone", "wrong-password"); code != 401 {
			t.Fatal(i, code)
		}
	}
	if code := loginFrom(a, proxy, "203.0.113.5", "someone", "wrong-password"); code != 429 {
		t.Fatal("超过账号尝试上限后应限流", code)
	}
	if code := loginFrom(a, proxy, "203.0.113.5", "admin", "test-only-initial-password"); code != 200 {
		t.Fatal("同一来源的其他账号不应被锁", code)
	}
	if code := loginFrom(a, proxy, "198.51.100.7", "someone", "wrong-password"); code != 401 {
		t.Fatal("其他来源不应被锁", code)
	}
	// 非受信任来源伪造转发头时按直连地址计数。
	for i := 0; i < loginAccountLimit; i++ {
		loginFrom(a, "192.0.2.10:1234", fmt.Sprintf("203.0.113.%d", i+20), "other", "wrong-password")
	}
	if code := loginFrom(a, "192.0.2.10:1234", "203.0.113.99", "other", "wrong-password"); code != 429 {
		t.Fatal("伪造转发头绕过了限流", code)
	}
}

func TestClientIPAndTrustedProxies(t *testing.T) {
	proxies, err := parseTrustedProxies("10.0.0.1, 172.16.0.0/12")
	if err != nil {
		t.Fatal(err)
	}
	a := &App{trustedProxies: proxies}
	cases := []struct{ remote, forwarded, real, want string }{
		{"10.0.0.1:80", "1.1.1.1, 2.2.2.2", "", "2.2.2.2"},
		{"10.0.0.1:80", "1.1.1.1, 172.18.0.5", "", "1.1.1.1"},
		{"8.8.8.8:80", "1.1.1.1", "", "8.8.8.8"},
		{"10.0.0.1:80", "bad, 2.2.2.2", "", "2.2.2.2"},
		{"10.0.0.1:80", "2.2.2.2, bad", "", "10.0.0.1"},
		{"10.0.0.1:80", "", "3.3.3.3", "3.3.3.3"},
	}
	for _, c := range cases {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = c.remote
		if c.forwarded != "" {
			r.Header.Set("X-Forwarded-For", c.forwarded)
		}
		if c.real != "" {
			r.Header.Set("X-Real-IP", c.real)
		}
		if got := a.clientIP(r); got != c.want {
			t.Fatalf("%+v 得到 %s", c, got)
		}
	}
	if _, err = parseTrustedProxies("not-an-ip"); err == nil {
		t.Fatal("无效代理配置应拒绝启动")
	}
	if proxies, err = parseTrustedProxies("none"); err != nil || proxies != nil {
		t.Fatal("none 应表示不信任任何代理")
	}
}

func TestDefaultGateway(t *testing.T) {
	path := filepath.Join(t.TempDir(), "route")
	content := "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\n" +
		"eth0\t000012AC\t00000000\t0001\t0\t0\t0\t0000FFFF\n" +
		"eth0\t00000000\t010012AC\t0003\t0\t0\t0\t00000000\n"
	if err := os.WriteFile(path, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	if got := defaultGateway(path); got.String() != "172.18.0.1" {
		t.Fatal(got)
	}
	if defaultGateway(filepath.Join(t.TempDir(), "missing")) != nil {
		t.Fatal("缺少路由表时应返回空")
	}
}
