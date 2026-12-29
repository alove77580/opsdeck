// 作者：Lethe；创建日期：2026-12-24。
package app

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestNormalizeCreateContainerRequest(t *testing.T) {
	base := createContainerRequest{
		Name:       "demo-api",
		ArtifactID: "art123",
		BaseImage:  "eclipse-temurin:17-jre",
		Ports:      []createContainerPort{{HostPort: 8080, ContainerPort: 8080}},
		Mounts:     []DirectoryMount{{Source: "/opt/data/demo", Target: "/app/data", Initialize: true}},
		Env:        []createContainerEnv{{Key: "SPRING_PROFILES_ACTIVE", Value: "prod"}},
		JVMArgs:    `-Xms256m -Xmx512m -Duser.timezone="Asia/Shanghai"`,
		Confirmed:  true,
	}
	req := base
	jvm, err := normalizeCreateContainerRequest(&req)
	if err != nil {
		t.Fatalf("合法参数被拒绝: %v", err)
	}
	if req.DeployDir != "/opt/autoship-apps/demo-api" {
		t.Fatalf("默认部署目录不符合预期: %s", req.DeployDir)
	}
	if req.ImageJarPath != "/app/app.jar" || req.Network != "bridge" || req.RestartPolicy != "unless-stopped" {
		t.Fatalf("默认值填充错误: %+v", req)
	}
	if req.Ports[0].Protocol != "tcp" {
		t.Fatalf("默认端口协议应为 tcp: %s", req.Ports[0].Protocol)
	}
	if len(jvm) != 3 || jvm[2] != "-Duser.timezone=Asia/Shanghai" {
		t.Fatalf("JVM 参数解析错误: %#v", jvm)
	}

	// 验证超过 UTF-16 surrogate 范围的高位端口不会因 rune 转换冲突。
	highPort := base
	highPort.Ports = []createContainerPort{
		{HostPort: 55296, ContainerPort: 55296},
		{HostPort: 55297, ContainerPort: 55297},
	}
	if _, err := normalizeCreateContainerRequest(&highPort); err != nil {
		t.Fatalf("高位端口误判冲突: %v", err)
	}

	cases := []struct {
		name string
		edit func(*createContainerRequest)
	}{
		{"未确认", func(r *createContainerRequest) { r.Confirmed = false }},
		{"保留后缀容器名", func(r *createContainerRequest) { r.Name = "demo-autoship-old-123" }},
		{"业务镜像前缀", func(r *createContainerRequest) { r.BaseImage = "autoship-release/demo:1" }},
		{"scratch基础镜像", func(r *createContainerRequest) { r.BaseImage = "scratch" }},
		{"系统部署目录", func(r *createContainerRequest) { r.DeployDir = "/etc/demo" }},
		{"临时部署目录", func(r *createContainerRequest) { r.DeployDir = "/tmp/demo" }},
		{"非法JAR路径", func(r *createContainerRequest) { r.ImageJarPath = "/app/app.zip" }},
		{"共享容器网络", func(r *createContainerRequest) { r.Network = "container:other" }},
		{"挂载覆盖部署目录", func(r *createContainerRequest) { r.Mounts = []DirectoryMount{{Source: "/opt/autoship-apps/demo-api/data", Target: "/data"}} }},
		{"挂载遮挡镜像JAR", func(r *createContainerRequest) { r.Mounts = []DirectoryMount{{Source: "/opt/data/demo", Target: "/app"}} }},
		{"重复宿主机端口", func(r *createContainerRequest) {
			r.Ports = []createContainerPort{{HostPort: 8080, ContainerPort: 8080}, {HostPort: 8080, ContainerPort: 8081}}
		}},
		{"JVM注入字符", func(r *createContainerRequest) { r.JVMArgs = "-Xmx512m;rm -rf /" }},
		{"非法环境变量名", func(r *createContainerRequest) { r.Env = []createContainerEnv{{Key: "1BAD", Value: "x"}} }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			bad := base
			tc.edit(&bad)
			if _, err := normalizeCreateContainerRequest(&bad); err == nil {
				t.Fatalf("预期拒绝场景 %q，但校验通过", tc.name)
			}
		})
	}
}

func TestParseDockerNetworks(t *testing.T) {
	raw := strings.Join([]string{
		`{"Name":"bridge","Driver":"bridge","Scope":"local"}`,
		`{"Name":"host","Driver":"host","Scope":"local"}`,
		`{"Name":"app-net","Driver":"bridge","Scope":"local"}`,
		`{"Name":"container:skip","Driver":"null","Scope":"local"}`,
		`{"Name":"bridge","Driver":"bridge","Scope":"local"}`,
	}, "\n")
	nets, err := parseDockerNetworks(raw)
	if err != nil {
		t.Fatalf("解析失败: %v", err)
	}
	if len(nets) != 3 || nets[0].Name != "bridge" || nets[2].Name != "app-net" {
		t.Fatalf("网络解析结果异常: %+v", nets)
	}
}

func TestCreateContainerRoutePermissionsAndReadOnly(t *testing.T) {
	t.Setenv("AUTOSHIP_ADMIN_PASSWORD", "test-only-"+newID())
	app, err := New(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	defer app.collab.close()

	server := Server{
		ID:       newID(),
		Name:     "只读节点",
		Host:     "127.0.0.1",
		Port:     22,
		Username: "root",
		ReadOnly: true,
	}
	jar := Artifact{
		ID:      newID(),
		Name:    "demo.jar",
		Kind:    "jar",
		Size:    100,
		SHA256:  strings.Repeat("a", 64),
		Created: time.Now(),
	}
	if err := os.MkdirAll(filepath.Join(app.store.dir, "uploads"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(app.store.dir, "uploads", jar.ID), []byte("jar"), 0o600); err != nil {
		t.Fatal(err)
	}
	app.store.mu.Lock()
	app.store.state.Servers = append(app.store.state.Servers, server)
	app.store.state.Artifacts = append(app.store.state.Artifacts, jar)
	_ = app.store.saveLocked()
	app.store.mu.Unlock()

	setTestSession(app, "admin-tok", "admin")
	setTestSession(app, "viewer-tok", "viewer")

	body := map[string]any{
		"name":       "demo-api",
		"artifactId": jar.ID,
		"baseImage":  "eclipse-temurin:17-jre",
		"confirmed":  true,
	}

	rec := request(t, app, http.MethodPost, "/api/servers/"+server.ID+"/containers", body, &http.Cookie{Name: "autoship_session", Value: "viewer-tok"})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("只读账号预期 403，实际 %d: %s", rec.Code, rec.Body.String())
	}

	rec = request(t, app, http.MethodPost, "/api/servers/"+server.ID+"/containers", body, &http.Cookie{Name: "autoship_session", Value: "admin-tok"})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("只读服务器预期 403，实际 %d: %s", rec.Code, rec.Body.String())
	}

	// 可写服务器但安装包不存在时应返回 400（不触发 SSH）。
	writable := Server{
		ID:       newID(),
		Name:     "可写节点",
		Host:     "127.0.0.1",
		Port:     22,
		Username: "root",
		ReadOnly: false,
	}
	app.store.mu.Lock()
	app.store.state.Servers = append(app.store.state.Servers, writable)
	_ = app.store.saveLocked()
	app.store.mu.Unlock()
	badBody := map[string]any{
		"name":       "demo-api",
		"artifactId": "missing-artifact",
		"baseImage":  "eclipse-temurin:17-jre",
		"confirmed":  true,
	}
	rec = request(t, app, http.MethodPost, "/api/servers/"+writable.ID+"/containers", badBody, &http.Cookie{Name: "autoship_session", Value: "admin-tok"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("无效安装包预期 400，实际 %d: %s", rec.Code, rec.Body.String())
	}

	// 验证网络列表路由已注册且鉴权生效。
	rec = request(t, app, http.MethodGet, "/api/servers/"+writable.ID+"/container-networks", nil, &http.Cookie{Name: "autoship_session", Value: "admin-tok"})
	if rec.Code == http.StatusNotFound || rec.Code == http.StatusForbidden {
		t.Fatalf("网络列表路由异常，实际 %d: %s", rec.Code, rec.Body.String())
	}

	// 验证 remoteCommand 可以正确拼接 container_create.py 及其全部依赖模块。
	cmd := remoteCommand("container_create.py")
	for _, needle := range []string{"def runtime_jar(", "def probe_writable(", "def wait_runtime_ready(", "def _dockerfile_plan(", "def run_create("} {
		if !strings.Contains(cmd, needle) {
			t.Fatalf("remoteCommand(container_create.py) 缺少依赖符号: %s", needle)
		}
	}
}
