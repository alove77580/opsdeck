// 作者：Lethe；创建日期：2026-12-14。
package app

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestLegacyJarDirsAutoMigrationVsNewServerEmpty(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "test-only-initial-password")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD_FILE", "")

	// 先初始化存储以生成 master.key，再写入旧版 state.json（无 jarDirsDefaultMigrated，且历史服务器未填 jarDirs）。
	s, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	legacyState := s.state
	legacyState.JarDirsDefaultMigrated = false
	legacyState.Servers = []Server{{
		ID:          "legacy-srv",
		Name:        "公司老服务器",
		Host:        "127.0.0.1",
		Port:        22,
		Username:    "root",
		Fingerprint: "SHA256:legacy",
		ReadOnly:    true,
	}}
	raw, err := json.MarshalIndent(legacyState, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "state.json"), raw, 0600); err != nil {
		t.Fatal(err)
	}

	// 重新打开存储，验证历史服务器自动迁移出 /ldmc。
	migrated, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	if !migrated.state.JarDirsDefaultMigrated {
		t.Fatal("迁移标志未置为 true")
	}
	if !slices.Equal(migrated.state.Servers[0].JarDirs, []string{"/ldmc"}) || migrated.state.Servers[0].JarDir != "/ldmc" {
		t.Fatalf("老服务器未自动迁移 /ldmc：%+v", migrated.state.Servers[0])
	}

	// 启动 App 新建一台不填 JAR 目录的纯 Nginx 服务器，确认保持空切片且重启后仍为空。
	a, err := New(dir, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = a.Close() })
	admin := loginCookie(t, a, "admin", "test-only-initial-password")
	w := request(t, a, "POST", "/api/servers", map[string]any{
		"name":        "纯 Nginx 服务器",
		"host":        "127.0.0.2",
		"port":        22,
		"username":    "ubuntu",
		"fingerprint": "SHA256:ubuntu-only",
		"password":    "test-only-password",
		"jarDirs":     []string{},
	}, admin)
	if w.Code != 200 {
		t.Fatalf("新建纯 Nginx 服务器失败：%d %s", w.Code, w.Body.String())
	}
	var created Server
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if len(created.JarDirs) != 0 || created.JarDir != "" {
		t.Fatalf("新建服务器不应默认 /ldmc：%+v", created)
	}

	reopened, err := OpenStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	srv, err := reopened.server(created.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(srv.jarDirectories()) != 0 {
		t.Fatalf("重启后新建服务器 JAR 目录不应被回填：%+v", srv.jarDirectories())
	}
}

func TestSaveServerAllowedSiteRootsAndManualSitesValidation(t *testing.T) {
	a := testApp(t)
	admin := loginCookie(t, a, "admin", "test-only-initial-password")

	base := func() map[string]any {
		return map[string]any{
			"name":        "Ubuntu Web",
			"host":        "10.0.0.5",
			"port":        22,
			"username":    "ubuntu",
			"fingerprint": "SHA256:ubuntu-web",
			"password":    "test-only-password",
		}
	}

	// 拒绝系统禁区与非绝对路径作为白名单根目录。
	for _, badRoot := range []string{"relative/path", "/", "/etc", "/etc/nginx", "/opt", "/tmp/sites", "/usr/share"} {
		body := base()
		body["allowedSiteRoots"] = []string{badRoot}
		if w := request(t, a, "POST", "/api/servers", body, admin); w.Code != 400 {
			t.Fatalf("非法白名单 %q 应返回 400，实际 %d %s", badRoot, w.Code, w.Body.String())
		}
	}

	// 拒绝系统禁区作为手动绑定站点路径。
	for _, badSite := range []string{"/", "/etc/nginx", "/var/www", "/www/wwwroot", "/tmp/demo"} {
		body := base()
		body["manualSites"] = []map[string]any{{"name": "bad", "path": badSite}}
		if w := request(t, a, "POST", "/api/servers", body, admin); w.Code != 400 {
			t.Fatalf("非法手动站点 %q 应返回 400，实际 %d %s", badSite, w.Code, w.Body.String())
		}
	}

	// 合法白名单与手动绑定站点应保存成功并规范化。
	body := base()
	body["allowedSiteRoots"] = []string{"/var/www/", "/srv/sites", "/var/www"}
	body["manualSites"] = []map[string]any{
		{"name": "官网", "path": "/var/www/official/", "domains": []string{"www.example.com"}},
	}
	w := request(t, a, "POST", "/api/servers", body, admin)
	if w.Code != 200 {
		t.Fatalf("保存合法服务器失败：%d %s", w.Code, w.Body.String())
	}
	var saved Server
	if err := json.Unmarshal(w.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(saved.AllowedSiteRoots, []string{"/var/www", "/srv/sites"}) {
		t.Fatalf("白名单未规范化去重：%+v", saved.AllowedSiteRoots)
	}
	if len(saved.ManualSites) != 1 || saved.ManualSites[0].Path != "/var/www/official" || saved.ManualSites[0].ID == "" {
		t.Fatalf("手动站点未规范化：%+v", saved.ManualSites)
	}

	// 旧客户端不传 allowedSiteRoots/manualSites 更新其他字段时，不得清空原值。
	update := base()
	update["id"] = saved.ID
	update["name"] = "Ubuntu Web 更新"
	if w := request(t, a, "POST", "/api/servers", update, admin); w.Code != 200 {
		t.Fatalf("更新服务器失败：%d %s", w.Code, w.Body.String())
	}
	stored, err := a.store.server(saved.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(stored.AllowedSiteRoots) != 2 || len(stored.ManualSites) != 1 {
		t.Fatalf("部分更新清空了白名单或手动站点：%+v", stored)
	}
}

func TestTrustSiteRootEndpointAndSecurity(t *testing.T) {
	a := testApp(t)
	a.store.state.Servers = []Server{{ID: "srv1", Name: "Web1", Host: "10.0.0.9", Port: 22, Username: "ubuntu", Fingerprint: "SHA256:ok"}}
	admin := loginCookie(t, a, "admin", "test-only-initial-password")

	// 非管理员无权调用信任目录接口。
	setTestSession(a, "viewer-trust-token", "viewer")
	if w := request(t, a, "POST", "/api/servers/srv1/trust-site-root", map[string]string{"sitePath": "/var/www/blog"}, &http.Cookie{Name: "autoship_session", Value: "viewer-trust-token"}); w.Code != 403 {
		t.Fatalf("只读账号应返回 403，实际 %d", w.Code)
	}

	// 系统禁区路径或推导父目录为过宽顶层目录时拒绝。
	for _, payload := range []map[string]string{
		{"sitePath": "/etc/nginx"},
		{"sitePath": "/opt/myapp"}, // 父目录 /opt 过宽禁止自动信任
		{"root": "/"},
		{"root": "/tmp"},
	} {
		if w := request(t, a, "POST", "/api/servers/srv1/trust-site-root", payload, admin); w.Code != 400 {
			t.Fatalf("危险信任请求 %+v 应返回 400，实际 %d %s", payload, w.Code, w.Body.String())
		}
	}

	// 通过 sitePath 自动推导安全父目录 /var/www 并持久化。
	w := request(t, a, "POST", "/api/servers/srv1/trust-site-root", map[string]string{"sitePath": "/var/www/blog"}, admin)
	if w.Code != 200 {
		t.Fatalf("信任目录失败：%d %s", w.Code, w.Body.String())
	}
	var resp struct {
		TrustedRoot string `json:"trustedRoot"`
		Server      Server `json:"server"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp.TrustedRoot != "/var/www" || !slices.Equal(resp.Server.AllowedSiteRoots, []string{"/var/www"}) {
		t.Fatalf("信任结果不符合预期：%+v", resp)
	}

	// 幂等重复调用不会重复追加。
	if w := request(t, a, "POST", "/api/servers/srv1/trust-site-root", map[string]string{"root": "/var/www/"}, admin); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	reopened, err := OpenStore(a.store.dir)
	if err != nil {
		t.Fatal(err)
	}
	srv, _ := reopened.server("srv1")
	if !slices.Equal(srv.AllowedSiteRoots, []string{"/var/www"}) {
		t.Fatalf("持久化白名单异常：%+v", srv.AllowedSiteRoots)
	}
}

func TestParseExtraBackupDirsAndRevalidateQueuedSite(t *testing.T) {
	got := parseExtraBackupDirs(" /data/backups , /mnt/disk/b ; relative/bad ; /data/backups/ ")
	if !slices.Equal(got, []string{"/data/backups", "/mnt/disk/b"}) {
		t.Fatalf("额外备份目录解析异常：%+v", got)
	}

	site := &Site{ID: "blog", Path: "/var/www/blog", RealPath: "/var/www/blog", AllowedRoot: "/var/www", Valid: true, TrustStatus: "trusted"}
	if _, _, err := revalidateQueuedTarget(site, nil, Discovery{Sites: []Site{{ID: "blog", Path: "/var/www/blog", RealPath: "/var/www/blog", AllowedRoot: "/var/www", Valid: true, TrustStatus: "unverified"}}}); err == nil {
		t.Fatal("未信任站点不应通过排队复核")
	}
	if _, _, err := revalidateQueuedTarget(site, nil, Discovery{Sites: []Site{{ID: "blog", Path: "/var/www/blog", RealPath: "/var/www/blog", AllowedRoot: "/var/www", Valid: true, TrustStatus: "trusted"}}}); err != nil {
		t.Fatalf("已信任站点应通过排队复核：%v", err)
	}
}
