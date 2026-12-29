// 作者：Lethe；创建日期：2026-12-19。
package app

import (
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func dauTestCleanup(t *testing.T, a *App) {
	t.Helper()
	t.Cleanup(func() {
		dauStates.Lock()
		delete(dauStates.apps, a)
		dauStates.Unlock()
	})
}

func dauTestApp(t *testing.T, dir string, now time.Time) *App {
	t.Helper()
	a := &App{store: &Store{dir: dir}, now: func() time.Time { return now }}
	dauTestCleanup(t, a)
	return a
}

func TestDAUDedupAndClients(t *testing.T) {
	a := dauTestApp(t, t.TempDir(), time.Date(2026, 12, 19, 12, 0, 0, 0, dauTimezone))
	r := httptest.NewRequest(http.MethodGet, "/api/servers", nil)
	a.recordDAU(r, "用户一")
	path := filepath.Join(a.store.dir, "dau-stats.json")
	// 设置旧修改时间，重复访问若写盘就会改变，可避免依赖文件系统时间精度。
	old := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	if err := os.Chtimes(path, old, old); err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 20; i++ {
		a.recordDAU(r, "用户一")
	}
	after, err := os.Stat(path)
	if err != nil || !after.ModTime().Equal(before.ModTime()) {
		t.Fatal("重复访问不应触发写盘", err)
	}
	if s := a.dauSnapshot(7).Summary; s.Today != 1 || s.TodayWeb != 1 || s.TodayDesktop != 0 {
		t.Fatalf("网页端去重统计错误：%+v", s)
	}
	r.Header.Set("X-OpsDeck-Client", "desktop")
	a.recordDAU(r, "用户一")
	if s := a.dauSnapshot(7).Summary; s.Today != 1 || s.TodayWeb != 1 || s.TodayDesktop != 1 {
		t.Fatalf("跨端去重统计错误：%+v", s)
	}
	r.Header.Del("X-OpsDeck-Client")
	r.Header.Set("User-Agent", "OpsDeckDesktop/1.0 Windows")
	a.recordDAU(r, "用户二")
	if s := a.dauSnapshot(7).Summary; s.Today != 2 || s.TodayWeb != 2 || s.TodayDesktop != 1 {
		t.Fatalf("已弃用旧 UA 不应再被识别为桌面端：%+v", s)
	}
	a.recordDAU(r, "")
	if a.dauSnapshot(7).Summary.TotalUnique != 2 {
		t.Fatal("空用户不能计入日活")
	}
}

func TestDAUSeriesAndSummary(t *testing.T) {
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, dauTimezone)
	a := dauTestApp(t, t.TempDir(), now)
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	for _, event := range []struct {
		days int
		ids  []string
	}{
		{30, []string{"庚"}},
		{29, []string{"戊", "己"}},
		{7, []string{"丁"}},
		{6, []string{"甲", "乙", "丙"}},
		{1, []string{"甲", "乙", "丙"}},
		{0, []string{"甲", "乙"}},
	} {
		at := now.AddDate(0, 0, -event.days)
		a.now = func() time.Time { return at }
		for _, id := range event.ids {
			a.recordDAU(r, id)
		}
	}
	a.now = func() time.Time { return now }
	got := a.dauSnapshot(7)
	if got.Days != 7 || got.Timezone != "Asia/Shanghai" || len(got.Series) != 7 {
		t.Fatalf("响应契约不符：%+v", got)
	}
	for i, p := range got.Series {
		wantDate := now.AddDate(0, 0, i-6).Format(time.DateOnly)
		wantCount := 0
		if i == 0 || i == 5 {
			wantCount = 3
		} else if i == 6 {
			wantCount = 2
		}
		if p.Date != wantDate || p.DAU != wantCount || p.Web != wantCount || p.Desktop != 0 {
			t.Fatalf("连续补零或排序错误，第 %d 项：%+v", i, p)
		}
	}
	s := got.Summary
	if s.Today != 2 || s.Yesterday != 3 || s.TotalUnique != 3 || s.Peak != 3 || s.PeakDate != "2026-12-13" {
		t.Fatalf("窗口统计错误：%+v", s)
	}
	if math.Abs(s.Avg7-8.0/7) > 1e-12 || math.Abs(s.Avg30-11.0/30) > 1e-12 {
		t.Fatalf("自然日平均值错误：%+v", s)
	}
	if s := a.dauSnapshot(30).Summary; s.TotalUnique != 6 || s.Peak != 3 || s.PeakDate != "2026-12-13" {
		t.Fatalf("跨天去重错误：%+v", s)
	}
	if a.dauSnapshot(90).Summary.TotalUnique != 7 {
		t.Fatal("长窗口未包含第 31 天用户")
	}
}

func TestDAUTimezoneRetentionAndRestart(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 19, 15, 59, 0, 0, time.UTC)
	a := dauTestApp(t, dir, now)
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	for _, days := range []int{180, 179} {
		at := now.AddDate(0, 0, -days)
		a.now = func() time.Time { return at }
		a.recordDAU(r, "旧用户")
	}
	a.now = func() time.Time { return now }
	a.recordDAU(r, "跨日用户")
	now = now.Add(time.Minute)
	a.now = func() time.Time { return now }
	r.Header.Set("X-OpsDeck-Client", "desktop")
	a.recordDAU(r, "跨日用户")
	got := a.dauSnapshot(7)
	if got.Series[6].Date != "2026-12-20" || got.Summary.Today != 1 || got.Summary.Yesterday != 1 || got.Summary.TotalUnique != 1 {
		t.Fatalf("东八区跨日统计错误：%+v", got)
	}
	restarted := dauTestApp(t, dir, now)
	if s := restarted.dauSnapshot(7).Summary; s != got.Summary {
		t.Fatalf("重启未恢复集合：%+v，应为 %+v", s, got.Summary)
	}
	var persisted dauStoreFile
	raw, err := os.ReadFile(filepath.Join(dir, "dau-stats.json"))
	if err != nil || json.Unmarshal(raw, &persisted) != nil {
		t.Fatal("持久化文件无法读取", err)
	}
	if len(persisted.Days) != 2 {
		t.Fatalf("过期日期没有清理：%s", raw)
	}
	// 用新的实例加载同一文件后，同端重复事件仍不增加统计。
	restarted.recordDAU(r, "跨日用户")
	if restarted.dauSnapshot(7).Summary.TodayDesktop != 1 {
		t.Fatal("重启后桌面端集合未恢复")
	}
	isolated := dauTestApp(t, t.TempDir(), now)
	if s := isolated.dauSnapshot(7).Summary; s.Today != 0 || s.Peak != 0 || s.PeakDate != "" {
		t.Fatalf("实例状态发生串用：%+v", s)
	}
}

func TestDAUConcurrentRecording(t *testing.T) {
	a := dauTestApp(t, t.TempDir(), time.Date(2026, 12, 19, 12, 0, 0, 0, dauTimezone))
	var wg sync.WaitGroup
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func(desktop bool) {
			defer wg.Done()
			r := httptest.NewRequest(http.MethodGet, "/", nil)
			if desktop {
				r.Header.Set("X-OpsDeck-Client", "desktop")
			}
			a.recordDAU(r, "并发用户")
		}(i%2 == 0)
	}
	wg.Wait()
	if s := a.dauSnapshot(7).Summary; s.Today != 1 || s.TodayWeb != 1 || s.TodayDesktop != 1 {
		t.Fatalf("并发请求没有去重：%+v", s)
	}
}

func TestDAUAdminEndpointAndCollection(t *testing.T) {
	a := testApp(t)
	dauTestCleanup(t, a)
	path := "/api/admin/commercial/dau"
	if w := request(t, a, http.MethodGet, path, nil, nil); w.Code != http.StatusUnauthorized {
		t.Fatalf("未登录应返回 401：%d %s", w.Code, w.Body.String())
	}
	setTestSession(a, "dau-viewer-session", "viewer")
	viewer := &http.Cookie{Name: "autoship_session", Value: "dau-viewer-session"}
	if w := request(t, a, http.MethodGet, path, nil, viewer); w.Code != http.StatusForbidden {
		t.Fatalf("非管理员应返回 403：%d %s", w.Code, w.Body.String())
	}
	if a.dauSnapshot(7).Summary.Today != 1 {
		t.Fatal("登录身份确认处未采集日活")
	}
	admin := loginCookie(t, a, "admin", "test-only-initial-password")
	if a.dauSnapshot(7).Summary.Today != 2 {
		t.Fatal("登录成功处未采集日活")
	}
	for _, tc := range []struct {
		query string
		days  int
	}{{"", 30}, {"?days=7", 7}, {"?days=30", 30}, {"?days=90", 90}, {"?days=abc", 30}, {"?days=-1", 30}, {"?days=180", 30}} {
		w := request(t, a, http.MethodGet, path+tc.query, nil, admin)
		var got dauResponse
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &got) != nil {
			t.Fatalf("管理员查询失败：%d %s", w.Code, w.Body.String())
		}
		if got.Days != tc.days || len(got.Series) != tc.days || got.Timezone != "Asia/Shanghai" || got.Summary.TotalUnique != 2 {
			t.Fatalf("日期参数或响应错误：%s，%+v", tc.query, got)
		}
	}
}
