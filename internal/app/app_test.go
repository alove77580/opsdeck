// 作者：Lethe；创建日期：2026-10-13。
package app

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"
)

func TestLogStreamRedactsAcrossChunks(t *testing.T) {
	for size := 1; size <= 17; size++ {
		r := httptest.NewRecorder()
		w := &sseWriter{w: r, secrets: []string{"秘密-password", "long-key\nsecond-line"}}
		input := "中文日志 秘密-password long-key\nsecond-line 完成\n"
		for i := 0; i < len(input); i += size {
			end := i + size
			if end > len(input) {
				end = len(input)
			}
			if _, err := w.Write([]byte(input[i:end])); err != nil {
				t.Fatal(err)
			}
		}
		w.flush()
		var output string
		for _, line := range strings.Split(r.Body.String(), "\n") {
			if !strings.HasPrefix(line, "data: ") {
				continue
			}
			var chunk map[string]string
			if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &chunk); err != nil {
				t.Fatal(err)
			}
			output += chunk["text"]
		}
		if !utf8.ValidString(output) || output != "中文日志 [已隐藏] [已隐藏] 完成\n" {
			t.Fatalf("块大小 %d：%q", size, output)
		}
	}
}

func testApp(t *testing.T) *App {
	t.Helper()
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "test-only-initial-password")
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD_FILE", "")
	a, e := New(t.TempDir(), t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	// Windows 下需先关闭协作数据库，临时目录才能被清理。
	t.Cleanup(func() { _ = a.Close() })
	return a
}

func TestDiscoveryProtocolWithLoginMessages(t *testing.T) {
	data := `{"sites":[],"containers":[],"images":[],"backups":[],"warnings":[]}`
	for _, text := range []string{data, "首次登录提示\nAUTOSHIP_DISCOVERY_BEGIN\n" + data + "\nAUTOSHIP_DISCOVERY_END\n后续提示\n"} {
		var d Discovery
		if err := parseDiscovery(text, &d); err != nil {
			t.Fatal(err)
		}
	}
	for _, text := range []string{"登录提示", `{"sites":[]}`, "AUTOSHIP_DISCOVERY_BEGIN\n" + data, "AUTOSHIP_DISCOVERY_BEGIN\n{broken}\nAUTOSHIP_DISCOVERY_END"} {
		var d Discovery
		if err := parseDiscovery(text, &d); err == nil {
			t.Fatalf("不完整数据被接受：%s", text)
		}
	}
}

func TestDiscoverySnapshotPersistsAndIsolatesServers(t *testing.T) {
	a := testApp(t)
	first := Server{ID: "first", Host: "127.0.0.1"}
	second := Server{ID: "second", Host: "127.0.0.2"}
	a.store.state.Servers = []Server{first, second}
	admin := loginCookie(t, a, "admin", "test-only-initial-password")
	path := "/api/servers/first/discovery"
	if w := request(t, a, "GET", path, nil, nil); w.Code != 401 {
		t.Fatal(w.Code)
	}
	if w := request(t, a, "GET", path, nil, admin); strings.TrimSpace(w.Body.String()) != "null" {
		t.Fatal(w.Body.String())
	}
	d := Discovery{Sites: []Site{{ID: "PXHG", Note: "旧备注"}}, At: time.Now()}
	if err := a.store.saveDiscovery(first, d); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(a.store.dir)
	if err != nil || len(reopened.state.Discoveries[first.ID].Sites) != 1 {
		t.Fatal("资源快照未持久化", err)
	}
	// 新备注无需重新连接服务器即可覆盖快照中的备注。
	a.store.state.SiteNotes = map[string]map[string]string{"first": {"PXHG": "新备注"}}
	w := request(t, a, "GET", path, nil, admin)
	var result Discovery
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || result.Sites[0].Note != "新备注" {
		t.Fatal(w.Body.String(), err)
	}
	if w := request(t, a, "GET", "/api/servers/second/discovery", nil, admin); strings.TrimSpace(w.Body.String()) != "null" {
		t.Fatal("服务器快照混用", w.Body.String())
	}
	first.Host = "127.0.0.3"
	if err := a.store.saveDiscovery(first, d); err == nil {
		t.Fatal("配置变化后仍接受旧连接的发现结果")
	}
	// 迟到的旧结果不得覆盖较新的成功快照。
	d.At = d.At.Add(-time.Minute)
	d.Sites = nil
	if err := a.store.saveDiscovery(a.store.state.Servers[0], d); err != nil || len(a.store.state.Discoveries["first"].Sites) != 1 {
		t.Fatal("旧发现结果覆盖了新快照", err)
	}
	config := map[string]any{"id": "first", "name": "新连接", "host": "127.0.0.3", "port": 22, "username": "test", "fingerprint": "SHA256:test-only", "password": "test-only-password"}
	if w := request(t, a, "POST", "/api/servers", config, admin); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	reopened, err = OpenStore(a.store.dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := reopened.state.Discoveries["first"]; ok {
		t.Fatal("修改配置后旧快照没有持久失效")
	}
}

func TestSiteNotesPersistAndRemainLocal(t *testing.T) {
	a := testApp(t)
	a.store.state.Servers = []Server{{ID: "first", ReadOnly: true}, {ID: "second", ReadOnly: true}}
	admin := loginCookie(t, a, "admin", "test-only-initial-password")
	path := "/api/servers/first/site-notes"
	value := map[string]string{"siteId": "PXHG", "note": "  培训后台  "}
	if w := request(t, a, "POST", path, value, nil); w.Code != 401 {
		t.Fatal(w.Code)
	}
	if w := request(t, a, "POST", path, value, admin); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := request(t, a, "POST", "/api/servers/second/site-notes", map[string]string{"siteId": "PXHG", "note": "第二台网站"}, admin); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	reopened, err := OpenStore(a.store.dir)
	if err != nil {
		t.Fatal(err)
	}
	if reopened.state.SiteNotes["first"]["PXHG"] != "培训后台" || reopened.state.SiteNotes["second"]["PXHG"] != "第二台网站" {
		t.Fatal("备注未持久化或跨服务器混用")
	}
	if w := request(t, a, "POST", path, map[string]string{"siteId": "PXHG", "note": strings.Repeat("字", 201)}, admin); w.Code != 400 {
		t.Fatal(w.Code)
	}
	a.store.state.Users = append(a.store.state.Users, User{ID: "viewer", Username: "viewer", Role: "viewer"})
	setTestSession(a, "viewer-token", "viewer")
	if w := request(t, a, "POST", path, value, &http.Cookie{Name: "autoship_session", Value: "viewer-token"}); w.Code != 403 {
		t.Fatal(w.Code)
	}
	if w := request(t, a, "POST", path, map[string]string{"siteId": "PXHG", "note": ""}, admin); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if a.store.state.SiteNotes["first"]["PXHG"] != "" {
		t.Fatal("备注未清除")
	}
}

// setTestSession 注入指定角色的登录会话，并确保对应账号存在，以符合每次请求按账号实时鉴权。
func setTestSession(a *App, token, role string) {
	id := "test-" + role
	a.store.mu.Lock()
	exists := false
	for _, u := range a.store.state.Users {
		exists = exists || u.ID == id
	}
	if !exists {
		a.store.state.Users = append(a.store.state.Users, User{ID: id, Username: id, Role: role})
	}
	a.store.mu.Unlock()
	// 测试账号在启动后才写入，按旧角色幂等导入新授权体系，等同于升级迁移。
	if err := a.importLegacyAccount(User{ID: id, Username: id, Role: role}); err != nil {
		panic(err)
	}
	a.mu.Lock()
	a.sessions[sessionKey(token)] = session{User: User{ID: id, Role: role}, Expires: time.Now().Add(time.Hour)}
	a.mu.Unlock()
}
func request(t *testing.T, a *App, method, path string, value any, cookie *http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	var data []byte
	if value != nil {
		var e error
		data, e = json.Marshal(value)
		if e != nil {
			t.Fatal(e)
		}
	}
	r := httptest.NewRequest(method, path, bytes.NewReader(data))
	r.Header.Set("X-AutoShip-Request", "1")
	r.RemoteAddr = "127.0.0.1:1234"
	if cookie != nil {
		r.AddCookie(cookie)
	}
	w := httptest.NewRecorder()
	a.Handler().ServeHTTP(w, r)
	return w
}
func loginCookie(t *testing.T, a *App, name, password string) *http.Cookie {
	t.Helper()
	w := request(t, a, "POST", "/api/login", map[string]string{"username": name, "password": password}, nil)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	return w.Result().Cookies()[0]
}

func TestCredentialsRolesAndReadOnlyDefaults(t *testing.T) {
	a := testApp(t)
	admin := loginCookie(t, a, "admin", "test-only-initial-password")
	w := request(t, a, "POST", "/api/servers", map[string]any{"name": "测试服务器", "host": "example.test", "port": 22, "username": "tester", "password": "test-only-ssh-password", "fingerprint": "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}, admin)
	if w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	var s Server
	if e := json.Unmarshal(w.Body.Bytes(), &s); e != nil {
		t.Fatal(e)
	}
	if !s.ReadOnly || !s.HasCredentials || s.Secret != "" {
		t.Fatal("服务器必须默认只读且隐藏凭据", s)
	}
	raw, e := os.ReadFile(filepath.Join(a.store.dir, "state.json"))
	if e != nil {
		t.Fatal(e)
	}
	if bytes.Contains(raw, []byte("test-only-ssh-password")) || bytes.Contains(raw, []byte("test-only-initial-password")) {
		t.Fatal("持久化配置出现明文密码")
	}
	stored, _ := a.store.server(s.ID)
	decoded, e := a.store.decrypt(stored.Secret)
	if e != nil || decoded.Password != "test-only-ssh-password" {
		t.Fatal("加密凭据不能正确解密", e)
	}
	ciphertext, _ := base64.StdEncoding.DecodeString(stored.Secret)
	ciphertext[len(ciphertext)-1] ^= 1
	if _, e = a.store.decrypt(base64.StdEncoding.EncodeToString(ciphertext)); e == nil {
		t.Fatal("篡改密文必须被拒绝")
	}
	w = request(t, a, "POST", "/api/users", map[string]any{"username": "reader", "password": "test-only-reader-password", "roleIds": []string{"role-legacy-viewer"}}, admin)
	if w.Code != 201 {
		t.Fatal(w.Body.String())
	}
	viewer := loginCookie(t, a, "reader", "test-only-reader-password")
	if w = request(t, a, "GET", "/api/servers", nil, viewer); w.Code != 200 || strings.Contains(w.Body.String(), "test-only-ssh-password") {
		t.Fatal("只读账号读取配置不应暴露凭据")
	}
	if w = request(t, a, "POST", "/api/servers", map[string]string{}, viewer); w.Code != 403 {
		t.Fatal("只读账号不能配置服务器", w.Code)
	}
	if w = request(t, a, "POST", "/api/artifacts", map[string]string{}, viewer); w.Code != 403 {
		t.Fatal("只读账号不能上传文件", w.Code)
	}
	if w = request(t, a, "POST", "/api/releases", map[string]string{"serverId": s.ID}, admin); w.Code != 403 {
		t.Fatal("只读服务器必须在远端连接前拒绝发布", w.Code, w.Body.String())
	}
	if w = request(t, a, "GET", "/api/tasks", nil, nil); w.Code != 401 {
		t.Fatal("未认证请求必须被拒绝")
	}
}

func TestOriginProtectionAndRestartRecovery(t *testing.T) {
	a := testApp(t)
	r := httptest.NewRequest("POST", "http://local.test/api/login", strings.NewReader(`{}`))
	r.Header.Set("X-AutoShip-Request", "1")
	r.Header.Set("Origin", "http://other.test")
	w := httptest.NewRecorder()
	a.Handler().ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatal("跨站请求未被拒绝")
	}
	task := Task{ID: newID(), ServerID: "server", Status: "running", BackupPath: "/backups/test", Created: time.Now()}
	if e := a.reserve(task, ""); e != nil {
		t.Fatal(e)
	}
	reopened, e := OpenStore(a.store.dir)
	if e != nil {
		t.Fatal(e)
	}
	if reopened.state.Tasks[0].Status != "interrupted" {
		t.Fatal("重启不能自动重放任务")
	}
	if e = os.Remove(filepath.Join(a.store.dir, "master.key")); e != nil {
		t.Fatal(e)
	}
	if _, e = OpenStore(a.store.dir); e == nil {
		t.Fatal("已有数据缺少密钥时不能重新生成密钥")
	}
}

func TestConcurrentReservationsAndMaintenance(t *testing.T) {
	a := testApp(t)
	var success atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if a.reserve(Task{ID: newID(), ServerID: "same", Status: "queued"}, "") == nil {
				success.Add(1)
			}
		}()
	}
	wg.Wait()
	if success.Load() != 1 {
		t.Fatalf("同一服务器同时通过 %d 个任务", success.Load())
	}
	if e := os.WriteFile(filepath.Join(a.store.dir, "maintenance.lock"), nil, 0600); e != nil {
		t.Fatal(e)
	}
	if e := a.reserve(Task{ID: newID(), ServerID: "other", Status: "queued"}, ""); e == nil {
		t.Fatal("升级维护期间不能新增发布")
	}
}

func TestSharedDirectoryScope(t *testing.T) {
	site := Site{RealPath: "/www/sites/main/index", Shared: []string{"main", "linked"}}
	if e := validateSiteScope(site, site.RealPath, []string{"linked", "main"}); e != nil {
		t.Fatal(e)
	}
	for _, args := range []struct {
		path   string
		shared []string
	}{{"/www/sites/other/index", site.Shared}, {site.RealPath, []string{"main"}}, {site.RealPath, []string{"main", "linked", "new"}}} {
		if e := validateSiteScope(site, args.path, args.shared); e == nil {
			t.Fatal("过期的发布范围必须被拒绝", args)
		}
	}
}

func TestBootstrapPasswordFileRemoved(t *testing.T) {
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "")
	dir := t.TempDir()
	password := filepath.Join(dir, "bootstrap-password")
	if e := os.WriteFile(password, []byte("test-only-file-password"), 0600); e != nil {
		t.Fatal(e)
	}
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD_FILE", password)
	if _, e := OpenStore(dir); e != nil {
		t.Fatal(e)
	}
	if _, e := os.Stat(password); !os.IsNotExist(e) {
		t.Fatal("初始化密码文件没有清理")
	}
	if _, e := OpenStore(dir); e != nil {
		t.Fatal("已初始化后不应要求密码文件再次存在", e)
	}
}

func makeZIP(t *testing.T, entries []string, link bool) string {
	t.Helper()
	filename := filepath.Join(t.TempDir(), "bundle.zip")
	f, e := os.Create(filename)
	if e != nil {
		t.Fatal(e)
	}
	z := zip.NewWriter(f)
	for _, name := range entries {
		h := &zip.FileHeader{Name: name, Method: zip.Deflate}
		if link {
			h.SetMode(os.ModeSymlink | 0777)
		}
		w, e := z.CreateHeader(h)
		if e != nil {
			t.Fatal(e)
		}
		_, _ = w.Write([]byte("test content"))
	}
	if e = z.Close(); e != nil {
		t.Fatal(e)
	}
	f.Close()
	return filename
}
func TestArchiveBoundary(t *testing.T) {
	for _, tc := range []struct {
		name           string
		entries        []string
		kind, root     string
		link, rejected bool
	}{
		{"直接前端", []string{"index.html", "assets/app.js"}, "site", "", false, false},
		{"外层目录", []string{"dist/index.html", "dist/assets/app.js"}, "site", "dist", false, false},
		{"Mac外层目录", []string{"dist/index.html", "dist/assets/app.js", "__MACOSX/._dist", "__MACOSX/dist/._index.html", ".DS_Store", "dist/.DS_Store", "dist/assets/._app.js"}, "site", "dist", false, false},
		{"Mac直接前端", []string{"index.html", "assets/app.js", "__MACOSX/._index.html", ".DS_Store", "assets/._app.js"}, "site", "", false, false},
		{"元数据不能充当入口", []string{"__MACOSX/dist/index.html", "dist/assets/app.js"}, "site", "", false, true},
		{"资源分叉不能充当入口", []string{"._dist/index.html"}, "site", "", false, true},
		{"元数据仍检查越界", []string{"dist/index.html", "__MACOSX/../escape"}, "site", "", false, true},
		{"元数据仍检查重复", []string{"dist/index.html", "__MACOSX/._dist", "__MACOSX/._dist"}, "site", "", false, true},
		{"相似名称不忽略", []string{"dist/index.html", "__MACOSX.txt"}, "site", "", false, true},
		{"普通隐藏目录保留", []string{"dist/index.html", "dist/.well-known/site.json"}, "site", "dist", false, false},
		{"额外文件", []string{"dist/index.html", "outside.txt"}, "site", "", false, true},
		{"绝对路径", []string{"index.html", "/etc/passwd"}, "site", "", false, true},
		{"越界路径", []string{"index.html", "../escape"}, "site", "", false, true},
		{"内部上级路径", []string{"index.html", "assets/../other"}, "site", "", false, true},
		{"软链接", []string{"index.html"}, "site", "", true, true},
		{"重复文件", []string{"index.html", "index.html"}, "site", "", false, true},
		{"有效JAR", []string{"META-INF/MANIFEST.MF", "app/Main.class"}, "jar", "", false, false},
		{"伪JAR", []string{"app/Main.class"}, "jar", "", false, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root, _, e := inspectArchive(makeZIP(t, tc.entries, tc.link), tc.kind)
			if (e != nil) != tc.rejected {
				t.Fatal(e)
			}
			if !tc.rejected && root != tc.root {
				t.Fatal(root)
			}
		})
	}
}

// TestDirectoryMountConfiguration 校验本地配置持久化和账号权限，不连接远端。
func TestDirectoryMountConfiguration(t *testing.T) {
	a := testApp(t)
	id := newID()
	a.store.state.Servers = []Server{{ID: id, ReadOnly: true}}
	token := "directory-mount-test"
	cookie := &http.Cookie{Name: "autoship_session", Value: token}
	endpoint := "/api/servers/" + id + "/directory-mounts"
	value := map[string]any{"container": "application", "mounts": []DirectoryMount{{Source: "/opt/upFiles", Target: "/opt/upFiles", Initialize: true}}}
	for _, role := range []string{"viewer", "operator"} {
		setTestSession(a, token, role)
		if w := request(t, a, "POST", endpoint, value, cookie); w.Code != 403 {
			t.Fatal(role, w.Code, w.Body.String())
		}
		if w := request(t, a, "GET", endpoint+"?container=application", nil, cookie); w.Code != 200 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	setTestSession(a, token, "admin")
	if w := request(t, a, "POST", endpoint, value, cookie); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	reopened, err := OpenStore(a.store.dir)
	if err != nil || len(reopened.state.ServiceMounts[id]["application"]) != 1 {
		t.Fatal(err)
	}
	if w := request(t, a, "GET", endpoint+"?container=application", nil, cookie); w.Code != 200 || !strings.Contains(w.Body.String(), "/opt/upFiles") {
		t.Fatal(w.Code, w.Body.String())
	}
	for _, mounts := range [][]DirectoryMount{
		{{Source: "relative", Target: "/opt/upFiles"}},
		{{Source: "/proc/files", Target: "/opt/upFiles"}},
		{{Source: "/data/uploads", Target: "/"}},
		{{Source: "/data/uploads", Target: "/opt/upFiles", ReadOnly: true, Initialize: true}},
		{{Source: "/data/one", Target: "/opt/upFiles"}, {Source: "/data/two", Target: "/opt/upFiles/nested"}},
	} {
		if err := validateDirectoryMounts(mounts); err == nil {
			t.Fatal("应拒绝无效映射", mounts)
		}
	}
}

// TestJarUploadDirectoryHints 只返回上传目录候选，不混入配置中的其他字段。
func TestJarUploadDirectoryHints(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "sample.jar")
	f, err := os.Create(filename)
	if err != nil {
		t.Fatal(err)
	}
	z := zip.NewWriter(f)
	for name, content := range map[string]string{
		"BOOT-INF/classes/application-prod.yml":   "jeecg:\n  path:\n    upload: /opt/upFiles\n  password: ignore-value\n",
		"BOOT-INF/classes/application-test.yml":   "path:\n  upload: /opt/upFiles\n",
		"BOOT-INF/classes/application.properties": "jeecg.path.upload=/data/uploads\n",
		"BOOT-INF/classes/unrelated.yml":          "upload: /not/a/runtime/hint\n",
		"BOOT-INF/classes/application-dev.yml":    "upload: ${UPLOAD_DIR}\n",
	} {
		writer, e := z.Create(name)
		if e != nil {
			t.Fatal(e)
		}
		if _, e = writer.Write([]byte(content)); e != nil {
			t.Fatal(e)
		}
	}
	if err = z.Close(); err != nil {
		t.Fatal(err)
	}
	if err = f.Close(); err != nil {
		t.Fatal(err)
	}
	result := jarUploadDirs(filename)
	if len(result) != 2 || result[0] != "/data/uploads" || result[1] != "/opt/upFiles" {
		t.Fatal(result)
	}
}

// TestArtifactRetentionGroups 校验各文件名独立保留，且使用中的旧包与刚上传的包不会被清理。
func TestArtifactRetentionGroups(t *testing.T) {
	now := time.Now()
	artifacts := []Artifact{}
	for _, group := range []struct{ kind, name string }{{"site", "dist.zip"}, {"site", "admin.zip"}, {"jar", "app.jar"}} {
		for i := 0; i < 4; i++ {
			artifacts = append(artifacts, Artifact{ID: group.name + string(rune('0'+i)), Kind: group.kind, Name: group.name, Created: now.Add(time.Duration(i) * time.Hour)})
		}
	}
	tasks := []Task{{ArtifactID: "dist.zip0", Status: "queued"}, {ArtifactID: "app.jar0", Status: "interrupted"}}
	ids := artifactRetentionCandidates(artifacts, tasks, 2, "admin.zip0", "filename")
	selected := map[string]bool{}
	for _, id := range ids {
		selected[id] = true
	}
	if len(ids) != 3 || !selected["dist.zip1"] || !selected["admin.zip1"] || !selected["app.jar1"] {
		t.Fatal(ids)
	}
}

// TestArtifactManagementPermissionsAndHistory 只清理上传文件，保留历史及其他文件，非管理员不能删除。
func TestArtifactManagementPermissionsAndHistory(t *testing.T) {
	a := testApp(t)
	id := newID()
	filename := filepath.Join(a.store.dir, "uploads", id)
	if err := os.WriteFile(filename, []byte("package"), 0600); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(a.store.dir, "uploads", "user-file.txt")
	if err := os.WriteFile(other, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	a.store.state.Artifacts = []Artifact{{ID: id, Name: "app.jar", Kind: "jar", Created: time.Now()}}
	a.store.state.Tasks = []Task{{ID: newID(), ArtifactID: id, Status: "succeeded", BackupPath: "/unchanged/backup"}}
	token := "artifact-management-test"
	cookie := &http.Cookie{Name: "autoship_session", Value: token}
	for _, role := range []string{"viewer", "operator"} {
		setTestSession(a, token, role)
		for _, endpoint := range []struct{ method, path string }{{"DELETE", "/api/artifacts/" + id}, {"POST", "/api/artifact-policy"}, {"POST", "/api/artifacts/cleanup"}} {
			if w := request(t, a, endpoint.method, endpoint.path, map[string]any{}, cookie); w.Code != 403 {
				t.Fatal(role, w.Code, w.Body.String())
			}
		}
	}
	setTestSession(a, token, "admin")
	if w := request(t, a, "GET", "/api/artifact-policy", nil, cookie); w.Code != 200 || !strings.Contains(w.Body.String(), `"keepCount":5`) {
		t.Fatal(w.Code, w.Body.String())
	}
	for _, count := range []int{0, 1001} {
		if w := request(t, a, "POST", "/api/artifact-policy", map[string]any{"enabled": true, "keepCount": count}, cookie); w.Code != 400 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	if w := request(t, a, "POST", "/api/artifact-policy", map[string]any{"enabled": true, "keepCount": 2}, cookie); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	reopened, err := OpenStore(a.store.dir)
	if err != nil || reopened.state.ArtifactPolicy.KeepCount != 2 || !reopened.state.ArtifactPolicy.Enabled {
		t.Fatal(err)
	}
	if w := request(t, a, "POST", "/api/artifact-policy", map[string]any{"enabled": true, "keepCount": 2, "groupBy": "kind"}, cookie); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := request(t, a, "GET", "/api/artifact-policy", nil, cookie); w.Code != 200 || !strings.Contains(w.Body.String(), `"groupBy":"kind"`) {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := request(t, a, "POST", "/api/artifact-policy", map[string]any{"enabled": true, "keepCount": 2, "groupBy": "unknown"}, cookie); w.Code != 400 {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := request(t, a, "DELETE", "/api/artifacts/"+id, nil, cookie); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if _, err := os.Stat(filename); !os.IsNotExist(err) {
		t.Fatal("上传文件未删除", err)
	}
	if len(a.store.state.Artifacts) != 0 || len(a.store.state.Tasks) != 1 || a.store.state.Tasks[0].BackupPath != "/unchanged/backup" {
		t.Fatal("发布历史不应删除")
	}
	if raw, err := os.ReadFile(other); err != nil || string(raw) != "keep" {
		t.Fatal("非工具文件不应删除", err)
	}
	if err := a.reserve(Task{ID: newID(), ServerID: newID(), ArtifactID: id, Status: "queued"}, ""); err == nil {
		t.Fatal("选中后被删除的安装包不应再被任务预留")
	}
}

// TestArtifactProtectionAndMaintenance 校验活动任务、待核对任务和升级维护均能阻止误删。
func TestArtifactProtectionAndMaintenance(t *testing.T) {
	a := testApp(t)
	id := newID()
	filename := filepath.Join(a.store.dir, "uploads", id)
	if err := os.WriteFile(filename, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	a.store.state.Artifacts = []Artifact{{ID: id, Name: "app.jar", Kind: "jar", Created: time.Now()}}
	for _, status := range []string{"queued", "running", "interrupted"} {
		a.store.state.Tasks = []Task{{ArtifactID: id, Status: status}}
		a.store.mu.Lock()
		_, err := a.deleteArtifactLocked(id)
		a.store.mu.Unlock()
		if err == nil {
			t.Fatal("使用中的安装包应被保护", status)
		}
	}
	a.store.state.Tasks = nil
	if err := os.WriteFile(filepath.Join(a.store.dir, "maintenance.lock"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := a.cleanupArtifacts(false, ""); err == nil {
		t.Fatal("维护期间不应手动清理")
	}
	if _, err := os.Stat(filename); err != nil {
		t.Fatal(err)
	}
}

// TestArtifactDeletionRollbackAndRecovery 校验记录提交失败回退，以及重启恢复删除事务。
func TestArtifactDeletionRollbackAndRecovery(t *testing.T) {
	a := testApp(t)
	id := newID()
	filename := filepath.Join(a.store.dir, "uploads", id)
	if err := os.WriteFile(filename, []byte("original"), 0600); err != nil {
		t.Fatal(err)
	}
	a.store.state.Artifacts = []Artifact{{ID: id, Name: "app.jar", Kind: "jar", Created: time.Now()}}
	if err := a.store.saveLocked(); err != nil {
		t.Fatal(err)
	}
	stateFile := filepath.Join(a.store.dir, "state.json")
	savedState := stateFile + ".before-test"
	if err := os.Rename(stateFile, savedState); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(stateFile, 0700); err != nil {
		t.Fatal(err)
	}
	a.store.mu.Lock()
	deleted, err := a.deleteArtifactLocked(id)
	a.store.mu.Unlock()
	if err == nil || deleted || len(a.store.state.Artifacts) != 1 {
		t.Fatal(deleted, err)
	}
	if raw, err := os.ReadFile(filename); err != nil || string(raw) != "original" {
		t.Fatal("保存失败后原文件应恢复", err)
	}
	if err := os.Remove(stateFile); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(savedState, stateFile); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filename, filename+".deleting"); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(a.store.dir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filename); err != nil {
		t.Fatal("未提交删除应恢复文件", err)
	}
	if err := os.Rename(filename, filename+".deleting"); err != nil {
		t.Fatal(err)
	}
	reopened.state.Artifacts = nil
	if err := reopened.saveLocked(); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenStore(a.store.dir); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filename + ".deleting"); !os.IsNotExist(err) {
		t.Fatal("已提交删除应清理暂存文件", err)
	}
}

// TestArtifactDeleteRejectsUnsafeFiles 不允许路径穿越或递归删除伪装成安装包的目录。
func TestArtifactDeleteRejectsUnsafeFiles(t *testing.T) {
	a := testApp(t)
	a.store.state.Artifacts = []Artifact{{ID: "../state.json"}}
	if _, err := a.deleteArtifactLocked("../state.json"); err == nil {
		t.Fatal("越界编号应拒绝")
	}
	id := newID()
	directory := filepath.Join(a.store.dir, "uploads", id)
	if err := os.Mkdir(directory, 0700); err != nil {
		t.Fatal(err)
	}
	sentinel := filepath.Join(directory, "keep.txt")
	if err := os.WriteFile(sentinel, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	a.store.state.Artifacts = []Artifact{{ID: id}}
	if _, err := a.deleteArtifactLocked(id); err == nil {
		t.Fatal("目录不能按包文件递归删除")
	}
	if _, err := os.Stat(sentinel); err != nil {
		t.Fatal(err)
	}
}

// TestArtifactUploadRetentionAndTaskRelease 验证真实上传后执行保留策略，任务占用结束后可再次清理。
func TestArtifactUploadRetentionAndTaskRelease(t *testing.T) {
	a := testApp(t)
	a.store.state.ArtifactPolicy = ArtifactPolicy{Enabled: true, KeepCount: 1}
	token := "artifact-upload-test"
	setTestSession(a, token, "admin")
	raw, err := os.ReadFile(makeZIP(t, []string{"index.html", "assets/app.js"}, false))
	if err != nil {
		t.Fatal(err)
	}
	upload := func() Artifact {
		var body bytes.Buffer
		form := multipart.NewWriter(&body)
		writer, e := form.CreateFormFile("file", "dist.zip")
		if e != nil {
			t.Fatal(e)
		}
		if _, e = writer.Write(raw); e != nil {
			t.Fatal(e)
		}
		if e = form.Close(); e != nil {
			t.Fatal(e)
		}
		r := httptest.NewRequest("POST", "/api/artifacts", &body)
		r.Header.Set("Content-Type", form.FormDataContentType())
		r.Header.Set("X-AutoShip-Request", "1")
		r.AddCookie(&http.Cookie{Name: "autoship_session", Value: token})
		w := httptest.NewRecorder()
		a.Handler().ServeHTTP(w, r)
		if w.Code != 201 {
			t.Fatal(w.Code, w.Body.String())
		}
		var artifact Artifact
		if e = json.Unmarshal(w.Body.Bytes(), &artifact); e != nil {
			t.Fatal(e)
		}
		return artifact
	}
	first := upload()
	task := Task{ID: newID(), ServerID: newID(), ArtifactID: first.ID, Status: "queued"}
	if err := a.reserve(task, ""); err != nil {
		t.Fatal(err)
	}
	second := upload()
	if len(a.store.state.Artifacts) != 2 {
		t.Fatal("任务正在引用的旧包应额外保留")
	}
	if reason := a.artifactProtectedLocked(first.ID); reason == "" {
		t.Fatal("列表应标记保护原因")
	}
	a.finish(task.ID, "failed", "本地验证结束")
	count, err := a.cleanupArtifacts(true, "")
	if err != nil || count != 1 {
		t.Fatal(count, err)
	}
	if len(a.store.state.Artifacts) != 1 || a.store.state.Artifacts[0].ID != second.ID {
		t.Fatal(a.store.state.Artifacts)
	}
	if _, err := os.Stat(filepath.Join(a.store.dir, "uploads", second.ID)); err != nil {
		t.Fatal("新上传文件应保留", err)
	}
	a.store.state.ArtifactPolicy.Enabled = false
	third := upload()
	if len(a.store.state.Artifacts) != 2 {
		t.Fatal("关闭自动清理后应保留旧包")
	}
	count, err = a.cleanupArtifacts(false, "")
	if err != nil || count != 1 {
		t.Fatal(count, err)
	}
	if a.store.state.Artifacts[0].ID != third.ID {
		t.Fatal("手动清理应使用已保存份数")
	}
}

// TestArtifactReservationDeletionRace 校验同一个包的发布预留与删除不能同时成功。
func TestArtifactReservationDeletionRace(t *testing.T) {
	a := testApp(t)
	for i := 0; i < 8; i++ {
		id := newID()
		if err := os.WriteFile(filepath.Join(a.store.dir, "uploads", id), []byte("content"), 0600); err != nil {
			t.Fatal(err)
		}
		a.store.state.Artifacts = append(a.store.state.Artifacts, Artifact{ID: id, Kind: "jar", Name: "app.jar", Created: time.Now()})
		gate := make(chan struct{})
		result := make(chan bool, 2)
		go func() {
			<-gate
			result <- (a.reserve(Task{ID: newID(), ServerID: newID(), ArtifactID: id, Status: "queued"}, "") == nil)
		}()
		go func() {
			<-gate
			a.store.mu.Lock()
			deleted, err := a.deleteArtifactLocked(id)
			a.store.mu.Unlock()
			result <- (err == nil && deleted)
		}()
		close(gate)
		first, second := <-result, <-result
		if first == second {
			t.Fatal("发布预留与删除必须恰好一个成功", first, second)
		}
	}
}

// TestArtifactRetentionByKind 支持文件名带版本号时按类型统一保留，并保持前后端分别计数。
func TestArtifactRetentionByKind(t *testing.T) {
	now := time.Now()
	artifacts := []Artifact{
		{ID: "jar-old", Kind: "jar", Name: "app-1.0.jar", Created: now},
		{ID: "jar-new", Kind: "jar", Name: "app-2.0.jar", Created: now.Add(time.Hour)},
		{ID: "zip-old", Kind: "site", Name: "dist-v1.zip", Created: now},
		{ID: "zip-new", Kind: "site", Name: "dist-v2.zip", Created: now.Add(time.Hour)},
	}
	if ids := artifactRetentionCandidates(artifacts, nil, 1, "", "filename"); len(ids) != 0 {
		t.Fatal(ids)
	}
	ids := artifactRetentionCandidates(artifacts, nil, 1, "", "kind")
	selected := map[string]bool{}
	for _, id := range ids {
		selected[id] = true
	}
	if len(ids) != 2 || !selected["jar-old"] || !selected["zip-old"] {
		t.Fatal(ids)
	}
}
