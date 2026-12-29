// 作者：Lethe；创建日期：2026-12-27。
package app

import (
	"bytes"
	"encoding/json"
	"net/http"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func findRecommendation(items []EnvRecommendation, id string) (EnvRecommendation, bool) {
	for _, item := range items {
		if item.ID == id {
			return item, true
		}
	}
	return EnvRecommendation{}, false
}

func TestBuildEnvRecommendationsDockerStates(t *testing.T) {
	srv := Server{ID: "srv-1", Name: "原生测试机", Host: "10.0.0.2", Port: 22, Username: "root", ReadOnly: false}
	now := time.Now()

	// 1. Docker 缺失 + 国内网络
	dMissing := &Discovery{
		At: now,
		Environment: &ServerEnvironment{
			OS:                "Ubuntu 22.04",
			OSId:              "ubuntu",
			PackageManager:    "apt",
			User:              "root",
			IsRoot:            true,
			CanSudo:           true,
			DockerStatus:      "missing",
			Panels:            []string{"原生 Linux"},
			Region:            "cn",
			RecommendedMirror: "aliyun",
			RegionReason:      "检测到阿里云镜像更快",
			DiskDockerFree:    10 << 30,
		},
	}
	resp := buildEnvRecommendations(srv, dMissing, true)
	if resp.Region != "cn" || resp.RecommendedMirror != "aliyun" {
		t.Fatalf("应返回国内推荐源 aliyun，实际：%s / %s", resp.Region, resp.RecommendedMirror)
	}
	dockerRec, ok := findRecommendation(resp.Items, "docker")
	if !ok || !dockerRec.CanInstall || !strings.Contains(dockerRec.ManualCommand, "mirrors.aliyun.com") {
		t.Fatalf("缺失 Docker 时应推荐安装并使用国内源命令：%+v", dockerRec)
	}
	nginxRec, ok := findRecommendation(resp.Items, "nginx")
	if !ok || nginxRec.MutexGroup != "web" || !nginxRec.CanInstall {
		t.Fatalf("原生 Linux 缺 Web 时应推荐可选 Nginx：%+v", nginxRec)
	}
	openrestyRec, ok := findRecommendation(resp.Items, "openresty")
	if !ok || openrestyRec.MutexGroup != "web" || !openrestyRec.CanInstall {
		t.Fatalf("Ubuntu 缺 Web 时应提供互斥的 OpenResty 选项：%+v", openrestyRec)
	}

	// 2. Docker 已安装但未启动
	dStopped := &Discovery{
		At: now,
		Environment: &ServerEnvironment{
			OS:             "Debian 12",
			OSId:           "debian",
			PackageManager: "apt",
			User:           "root",
			IsRoot:         true,
			DockerStatus:   "stopped",
			WebServers:     []string{"nginx"},
			Panels:         []string{"原生 Linux"},
		},
	}
	resp = buildEnvRecommendations(srv, dStopped, true)
	if _, ok := findRecommendation(resp.Items, "docker_start"); !ok || len(resp.Items) != 1 {
		t.Fatalf("Docker 未启动时应只推荐启动服务：%+v", resp.Items)
	}

	// 3. Docker 无权限
	dNoPerm := &Discovery{
		At: now,
		Environment: &ServerEnvironment{
			OS:             "Ubuntu 24.04",
			OSId:           "ubuntu",
			PackageManager: "apt",
			User:           "deploy",
			IsRoot:         false,
			CanSudo:        true,
			DockerStatus:   "no_permission",
			WebServers:     []string{"openresty"},
			Panels:         []string{"原生 Linux"},
		},
	}
	resp = buildEnvRecommendations(srv, dNoPerm, true)
	permRec, ok := findRecommendation(resp.Items, "docker_group")
	if !ok || !permRec.CanInstall || !strings.Contains(permRec.Warning, "root") {
		t.Fatalf("Docker 无权限时应提示加入 docker 组及等价 root 风险：%+v", permRec)
	}

	// 4. Docker 就绪但缺 Compose
	dNoCompose := &Discovery{
		At: now,
		Environment: &ServerEnvironment{
			OS:               "Ubuntu 22.04",
			OSId:             "ubuntu",
			PackageManager:   "apt",
			User:             "root",
			IsRoot:           true,
			DockerAvailable:  true,
			DockerStatus:     "ready",
			ComposeAvailable: false,
			WebServers:       []string{"nginx"},
			Panels:           []string{"原生 Linux"},
		},
	}
	resp = buildEnvRecommendations(srv, dNoCompose, true)
	if _, ok := findRecommendation(resp.Items, "compose"); !ok || len(resp.Items) != 1 {
		t.Fatalf("仅缺 Compose 时应只推荐补装 Compose：%+v", resp.Items)
	}
}

func TestBuildEnvRecommendationsPanelProtectionAndPermissions(t *testing.T) {
	now := time.Now()
	srv := Server{ID: "srv-panel", Name: "1Panel 服务器", ReadOnly: false}

	// 1Panel + 容器内已有 Web，不应再推荐安装宿主机 Web。
	dContainerWeb := &Discovery{
		At: now,
		Environment: &ServerEnvironment{
			OS:                   "Ubuntu 22.04",
			OSId:                 "ubuntu",
			PackageManager:       "apt",
			User:                 "root",
			IsRoot:               true,
			DockerAvailable:      true,
			DockerStatus:         "ready",
			ComposeAvailable:     true,
			ContainerWebDetected: true,
			Panels:               []string{"1Panel"},
		},
	}
	resp := buildEnvRecommendations(srv, dContainerWeb, true)
	if len(resp.Items) != 0 {
		t.Fatalf("容器内已有 Web 且 Docker/Compose 就绪时不应产生推荐项：%+v", resp.Items)
	}

	// 1Panel 无 Web 时应标为面板托管且禁止宿主机自动安装。
	dPanelNoWeb := &Discovery{
		At: now,
		Environment: &ServerEnvironment{
			OS:               "Ubuntu 22.04",
			OSId:             "ubuntu",
			PackageManager:   "apt",
			User:             "root",
			IsRoot:           true,
			DockerAvailable:  true,
			DockerStatus:     "ready",
			ComposeAvailable: true,
			Panels:           []string{"1Panel"},
		},
	}
	resp = buildEnvRecommendations(srv, dPanelNoWeb, true)
	if len(resp.Items) != 1 || !resp.Items[0].PanelManaged || resp.Items[0].CanInstall {
		t.Fatalf("1Panel 托管下 Web 应禁止宿主机自动安装：%+v", resp.Items)
	}

	// 非 root 且无免密 sudo + 国际网络，应禁用一键安装但保留官方源命令。
	dNoSudo := &Discovery{
		At: now,
		Environment: &ServerEnvironment{
			OS:                "Debian 12",
			OSId:              "debian",
			PackageManager:    "apt",
			User:              "ops",
			IsRoot:            false,
			CanSudo:           false,
			DockerStatus:      "missing",
			Panels:            []string{"原生 Linux"},
			Region:            "global",
			RecommendedMirror: "official",
		},
	}
	resp = buildEnvRecommendations(srv, dNoSudo, true)
	dockerRec, ok := findRecommendation(resp.Items, "docker")
	if !ok || dockerRec.CanInstall || !strings.Contains(dockerRec.ManualCommand, "sudo ") || !strings.Contains(dockerRec.ManualCommand, "download.docker.com") {
		t.Fatalf("无免密 sudo 且国际网络应降级为复制官方源命令：%+v", dockerRec)
	}

	// 飞牛系统禁止强装 Docker。
	dFnOS := &Discovery{
		At: now,
		Environment: &ServerEnvironment{
			OS:             "fnOS",
			PackageManager: "apt",
			User:           "root",
			IsRoot:         true,
			DockerStatus:   "missing",
			Panels:         []string{"飞牛"},
		},
	}
	resp = buildEnvRecommendations(srv, dFnOS, true)
	dockerRec, ok = findRecommendation(resp.Items, "docker")
	if !ok || dockerRec.CanInstall || !dockerRec.PanelManaged {
		t.Fatalf("飞牛系统应禁止一键强装 Docker：%+v", dockerRec)
	}
}

func TestEnvInstallHTTPValidation(t *testing.T) {
	a := testApp(t)
	admin := loginCookie(t, a, "admin", "test-only-initial-password")

	// 新建可写服务器并写入含 1Panel 的模拟发现快照。
	w := request(t, a, "POST", "/api/servers", map[string]any{
		"name":        "EnvTest",
		"host":        "127.0.0.10",
		"port":        22,
		"username":    "root",
		"fingerprint": "SHA256:envtest",
		"password":    "test-only-password",
		"readOnly":    false,
		"jarDirs":     []string{},
	}, admin)
	if w.Code != 200 {
		t.Fatalf("创建服务器失败：%d %s", w.Code, w.Body.String())
	}
	var srv Server
	if err := json.Unmarshal(w.Body.Bytes(), &srv); err != nil {
		t.Fatal(err)
	}
	fullSrv, err := a.store.server(srv.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := a.store.saveDiscovery(fullSrv, Discovery{
		At: time.Now(),
		Environment: &ServerEnvironment{
			OS:                "Ubuntu 22.04",
			OSId:              "ubuntu",
			PackageManager:    "apt",
			User:              "root",
			IsRoot:            true,
			CanSudo:           true,
			DockerStatus:      "missing",
			Panels:            []string{"1Panel"},
			Region:            "cn",
			RecommendedMirror: "aliyun",
		},
	}); err != nil {
		t.Fatal(err)
	}

	// GET 推荐接口正常返回。
	w = request(t, a, "GET", "/api/servers/"+srv.ID+"/environment/recommendations", nil, admin)
	if w.Code != 200 {
		t.Fatalf("获取环境推荐失败：%d %s", w.Code, w.Body.String())
	}
	var rec EnvRecommendationsResponse
	if err := json.Unmarshal(w.Body.Bytes(), &rec); err != nil {
		t.Fatal(err)
	}
	if rec.RecommendedMirror != "aliyun" || !rec.PanelManaged || !rec.CanInstallPerm {
		t.Fatalf("推荐接口返回异常：%+v", rec)
	}

	// 未确认、非法操作、互斥操作、面板装 Web 必须全部拒绝（400）。
	cases := []struct {
		name string
		body map[string]any
	}{
		{"missing confirmed", map[string]any{"actions": []string{"docker"}, "mirror": "aliyun", "confirmed": false}},
		{"invalid action", map[string]any{"actions": []string{"rm -rf /"}, "mirror": "aliyun", "confirmed": true}},
		{"mutex web", map[string]any{"actions": []string{"nginx", "openresty"}, "mirror": "aliyun", "confirmed": true}},
		{"panel web blocked", map[string]any{"actions": []string{"nginx"}, "mirror": "aliyun", "confirmed": true}},
	}
	for _, tc := range cases {
		w = request(t, a, "POST", "/api/servers/"+srv.ID+"/environment/install", tc.body, admin)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("%s 应返回 400，实际 %d: %s", tc.name, w.Code, w.Body.String())
		}
	}

	// 只读服务器禁止执行安装（403）。
	w = request(t, a, "POST", "/api/servers", map[string]any{
		"id":          srv.ID,
		"name":        srv.Name,
		"host":        srv.Host,
		"port":        srv.Port,
		"username":    srv.Username,
		"fingerprint": srv.Fingerprint,
		"readOnly":    true,
		"jarDirs":     []string{},
	}, admin)
	if w.Code != 200 {
		t.Fatalf("切换只读失败：%d %s", w.Code, w.Body.String())
	}
	w = request(t, a, "POST", "/api/servers/"+srv.ID+"/environment/install", map[string]any{
		"actions":   []string{"docker"},
		"mirror":    "aliyun",
		"confirmed": true,
	}, admin)
	if w.Code != http.StatusForbidden {
		t.Fatalf("只读服务器应返回 403，实际 %d: %s", w.Code, w.Body.String())
	}
}

func TestRemoteTaskStatusEnvInstall(t *testing.T) {
	if got := remoteTaskStatus("env_install", "succeeded", nil); got != "succeeded" {
		t.Fatalf("期望 succeeded，实际 %s", got)
	}
	if got := remoteTaskStatus("env_install", "failed", nil); got != "failed" {
		t.Fatalf("期望 failed，实际 %s", got)
	}
	if got := remoteTaskStatus("env_install", "", nil); got != "interrupted" {
		t.Fatalf("缺少明确结果时应保留 interrupted，实际 %s", got)
	}
}

func TestInstallEnvPythonValidation(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		python, err = exec.LookPath("python")
		if err != nil {
			t.Skip("本机未安装 python3/python")
		}
	}
	for _, script := range []string{"remote/probe_env.py", "remote/discover.py", "remote/install_env.py"} {
		raw, err := scripts.ReadFile(script)
		if err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command(python, "-c", "import ast, sys; ast.parse(sys.stdin.read())")
		cmd.Stdin = bytes.NewReader(raw)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("%s 语法校验失败：%v %s", script, err, string(out))
		}
	}
	// 运行 install_env.py 传入互斥项，必须在任何系统变更前返回 failed。
	raw, _ := scripts.ReadFile("remote/install_env.py")
	cmd := exec.Command(python, "-c", string(raw))
	cmd.Stdin = strings.NewReader(`{"actions":["nginx","openresty"],"mirror":"aliyun","targetUser":"ubuntu"}`)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("install_env.py 执行异常：%v %s", err, string(out))
	}
	if !strings.Contains(string(out), `"status": "failed"`) {
		t.Fatalf("互斥参数应返回 status=failed，实际输出：%s", string(out))
	}
}
