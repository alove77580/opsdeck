// 作者：Lethe；创建日期：2026-12-27。
// 服务器运行环境推荐规则引擎与白名单安装任务接口。
package app

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
)

type EnvMirrorOption struct {
	ID          string `json:"id"`          // 源标识：official、aliyun、tuna
	Label       string `json:"label"`       // 中文显示名
	Description string `json:"description"` // 适用说明
}

type EnvRecommendation struct {
	ID                   string `json:"id"`                             // 推荐操作白名单标识
	Category             string `json:"category"`                       // docker、compose、web
	Title                string `json:"title"`                          // 卡片标题
	Status               string `json:"status"`                         // missing、stopped、no_permission、optional
	Severity             string `json:"severity"`                       // recommended、warning、optional
	ActionLabel          string `json:"actionLabel"`                    // 按钮文案
	Summary              string `json:"summary"`                        // 现状说明
	Impact               string `json:"impact"`                         // 对发布能力的影响
	CanInstall           bool   `json:"canInstall"`                     // 是否支持一键远程执行
	InstallBlockedReason string `json:"installBlockedReason,omitempty"` // 不可一键执行时的说明
	PanelManaged         bool   `json:"panelManaged,omitempty"`         // 是否由面板托管，避免宿主机包冲突
	MutexGroup           string `json:"mutexGroup,omitempty"`           // 互斥分组（如 web）
	Warning              string `json:"warning,omitempty"`              // 风险提示（如端口占用或 docker 组权限）
	ManualCommand        string `json:"manualCommand,omitempty"`        // 可直接复制执行的参考命令
}

type EnvRecommendationsResponse struct {
	ServerID          string              `json:"serverId"`
	ServerName        string              `json:"serverName"`
	Production        bool                `json:"production"`
	ReadOnly          bool                `json:"readOnly"`
	CanInstallPerm    bool                `json:"canInstallPerm"`
	Discovered        bool                `json:"discovered"`
	DiscoveredAt      *time.Time          `json:"discoveredAt,omitempty"`
	Environment       *ServerEnvironment  `json:"environment,omitempty"`
	Region            string              `json:"region"`            // cn、global、unknown
	RecommendedMirror string              `json:"recommendedMirror"` // aliyun、tuna、official
	RegionReason      string              `json:"regionReason"`
	AvailableMirrors  []EnvMirrorOption   `json:"availableMirrors"`
	PanelManaged      bool                `json:"panelManaged"`
	Items             []EnvRecommendation `json:"items"`
}

func envMirrorOptions() []EnvMirrorOption {
	return []EnvMirrorOption{
		{ID: "aliyun", Label: "阿里云镜像源", Description: "国内服务器默认优选，Docker 安装稳定且速度快"},
		{ID: "tuna", Label: "清华镜像源", Description: "国内教育网与多线备用镜像源"},
		{ID: "official", Label: "官方源", Description: "海外服务器或可直连 download.docker.com 时推荐"},
	}
}

func managedPanels(env *ServerEnvironment) []string {
	if env == nil {
		return nil
	}
	var out []string
	for _, p := range env.Panels {
		if p != "" && p != "原生 Linux" {
			out = append(out, p)
		}
	}
	return out
}

func dockerManualInstallCommand(env *ServerEnvironment, mirror string) string {
	prefix := ""
	if env != nil && !env.IsRoot {
		prefix = "sudo "
	}
	base := map[string]string{
		"aliyun":   "https://mirrors.aliyun.com/docker-ce/linux",
		"tuna":     "https://mirrors.tuna.tsinghua.edu.cn/docker-ce/linux",
		"official": "https://download.docker.com/linux",
	}[mirror]
	if base == "" {
		base = "https://download.docker.com/linux"
	}
	pkg := ""
	osID := ""
	if env != nil {
		pkg = env.PackageManager
		osID = strings.ToLower(env.OSId)
	}
	switch pkg {
	case "apt":
		distro := "ubuntu"
		if osID == "debian" {
			distro = "debian"
		}
		return fmt.Sprintf("%sapt-get update -y && %sapt-get install -y ca-certificates curl gnupg && %sinstall -m 0755 -d /etc/apt/keyrings && curl -fsSL %s/%s/gpg | %sgpg --dearmor -o /etc/apt/keyrings/docker.asc && echo \"deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] %s/%s $(. /etc/os-release && echo ${VERSION_CODENAME}) stable\" | %stee /etc/apt/sources.list.d/docker.list > /dev/null && %sapt-get update -y && %sapt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin && %ssystemctl enable --now docker", prefix, prefix, prefix, base, distro, prefix, base, distro, prefix, prefix, prefix, prefix)
	case "dnf", "yum":
		distro := "centos"
		if osID == "fedora" {
			distro = "fedora"
		}
		return fmt.Sprintf("curl -fsSL %s/%s/docker-ce.repo | sed 's|https://download.docker.com/linux|%s|g' | %stee /etc/yum.repos.d/docker-ce.repo > /dev/null && %s%s install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin && %ssystemctl enable --now docker", base, distro, base, prefix, prefix, pkg, prefix)
	case "apk":
		return fmt.Sprintf("%sapk update && %sapk add docker docker-cli-compose && %src-update add docker default && %src-service docker start", prefix, prefix, prefix, prefix)
	case "zypper":
		return fmt.Sprintf("%szypper --non-interactive install docker docker-compose && %ssystemctl enable --now docker", prefix, prefix)
	default:
		return "curl -fsSL https://get.docker.com | sh"
	}
}

func webManualInstallCommand(env *ServerEnvironment, kind string) string {
	prefix := ""
	if env != nil && !env.IsRoot {
		prefix = "sudo "
	}
	pkg := ""
	osID := ""
	if env != nil {
		pkg = env.PackageManager
		osID = strings.ToLower(env.OSId)
	}
	if kind == "nginx" {
		switch pkg {
		case "apt":
			return fmt.Sprintf("%sapt-get update -y && %sapt-get install -y nginx && %ssystemctl enable --now nginx", prefix, prefix, prefix)
		case "dnf", "yum":
			return fmt.Sprintf("%s%s install -y nginx && %ssystemctl enable --now nginx", prefix, pkg, prefix)
		case "apk":
			return fmt.Sprintf("%sapk update && %sapk add nginx && %src-update add nginx default && %src-service nginx start", prefix, prefix, prefix, prefix)
		case "zypper":
			return fmt.Sprintf("%szypper --non-interactive install nginx && %ssystemctl enable --now nginx", prefix, prefix)
		default:
			return "# 请使用当前系统的包管理器安装 nginx 并启动服务"
		}
	}
	switch pkg {
	case "apt":
		distro := "ubuntu"
		if osID == "debian" {
			distro = "debian"
		}
		return fmt.Sprintf("%sapt-get update -y && %sapt-get install -y --no-install-recommends ca-certificates wget gnupg lsb-release && wget -O - https://openresty.org/package/pubkey.gpg | %sgpg --dearmor -o /etc/apt/trusted.gpg.d/openresty.gpg && echo \"deb https://openresty.org/package/%s $(lsb_release -sc) main\" | %stee /etc/apt/sources.list.d/openresty.list > /dev/null && %sapt-get update -y && %sapt-get install -y openresty && %ssystemctl enable --now openresty", prefix, prefix, prefix, distro, prefix, prefix, prefix, prefix)
	case "dnf", "yum":
		distro := "centos"
		switch osID {
		case "rocky", "almalinux", "fedora", "rhel":
			distro = osID
		}
		return fmt.Sprintf("curl -fsSL https://openresty.org/package/%s/openresty.repo | %stee /etc/yum.repos.d/openresty.repo > /dev/null && %s%s install -y openresty && %ssystemctl enable --now openresty", distro, prefix, prefix, pkg, prefix)
	default:
		return "# 建议在受支持的 Debian/Ubuntu/RHEL 系系统上安装 OpenResty，或使用容器化部署"
	}
}

func envInstallBlockReason(s Server, env *ServerEnvironment, canInstallPerm bool) string {
	if s.ReadOnly {
		return "服务器当前处于只读模式，请先启用发布后再一键执行"
	}
	if !canInstallPerm {
		return "当前账号缺少「服务器运行环境安装」权限（server.env.install）"
	}
	if env != nil && !env.IsRoot && !env.CanSudo {
		return "当前 SSH 账号非 root 且未配置免密 sudo，请复制命令到终端手动执行"
	}
	return ""
}

func normalizeEnvMirror(mirror string, env *ServerEnvironment) string {
	if mirror == "aliyun" || mirror == "tuna" || mirror == "official" {
		return mirror
	}
	if env != nil && (env.RecommendedMirror == "aliyun" || env.RecommendedMirror == "tuna" || env.RecommendedMirror == "official") {
		return env.RecommendedMirror
	}
	return "official"
}

// buildEnvRecommendations 纯计算推荐清单，不发起任何远程 SSH 或网络请求。
func buildEnvRecommendations(s Server, d *Discovery, canInstallPerm bool) EnvRecommendationsResponse {
	resp := EnvRecommendationsResponse{
		ServerID:          s.ID,
		ServerName:        s.Name,
		Production:        s.Production,
		ReadOnly:          s.ReadOnly,
		CanInstallPerm:    canInstallPerm,
		AvailableMirrors:  envMirrorOptions(),
		Region:            "unknown",
		RecommendedMirror: "official",
		Items:             []EnvRecommendation{},
	}
	if d == nil || d.Environment == nil {
		return resp
	}
	env := d.Environment
	at := d.At
	resp.Discovered = true
	resp.DiscoveredAt = &at
	resp.Environment = env
	if env.Region != "" {
		resp.Region = env.Region
	}
	resp.RecommendedMirror = normalizeEnvMirror("", env)
	resp.RegionReason = env.RegionReason

	panels := managedPanels(env)
	resp.PanelManaged = len(panels) > 0
	panelNames := strings.Join(panels, "、")
	globalBlock := envInstallBlockReason(s, env, canInstallPerm)
	sudoWord := ""
	if !env.IsRoot {
		sudoWord = "sudo "
	}

	// 兼容旧快照（未包含 dockerStatus 字段）。
	dockerStatus := env.DockerStatus
	if dockerStatus == "" {
		if env.DockerAvailable {
			dockerStatus = "ready"
		} else {
			dockerStatus = "missing"
		}
	}

	switch dockerStatus {
	case "stopped":
		reason := globalBlock
		resp.Items = append(resp.Items, EnvRecommendation{
			ID:                   "docker_start",
			Category:             "docker",
			Title:                "启动 Docker 服务",
			Status:               "stopped",
			Severity:             "recommended",
			ActionLabel:          "启动服务",
			Summary:              "已检测到 Docker 程序，但守护进程未运行。",
			Impact:               "启动后即可发现容器、镜像并使用 JAR / Compose 发布。",
			CanInstall:           reason == "",
			InstallBlockedReason: reason,
			ManualCommand:        sudoWord + "systemctl enable --now docker",
		})
	case "no_permission":
		reason := globalBlock
		user := strings.TrimSpace(env.User)
		warning := "加入 docker 组后，该账号可通过 Docker 挂载宿主机目录，权限等价于 root，请确认仅授予受信任的运维账号。"
		cmd := ""
		if user != "" && user != "root" {
			cmd = fmt.Sprintf("%susermod -aG docker %s", sudoWord, user)
		} else {
			cmd = "# 请切换为 root 或为当前运维账号授予 docker 组权限"
			if reason == "" {
				reason = "无法确认目标普通用户名，请手动执行授权命令"
			}
		}
		resp.Items = append(resp.Items, EnvRecommendation{
			ID:                   "docker_group",
			Category:             "docker",
			Title:                "修复 Docker 访问权限",
			Status:               "no_permission",
			Severity:             "warning",
			ActionLabel:          "加入 docker 组",
			Summary:              fmt.Sprintf("已检测到 Docker，但当前 SSH 账号（%s）无权访问 Docker 守护进程。", user),
			Impact:               "修复并重新连接 SSH 后，即可查看容器日志、发现容器和发布 JAR 服务。",
			CanInstall:           reason == "",
			InstallBlockedReason: reason,
			Warning:              warning,
			ManualCommand:        cmd,
		})
	case "missing":
		reason := globalBlock
		panelOnly := false
		if slices.Contains(panels, "飞牛") {
			panelOnly = true
			if reason == "" {
				reason = "飞牛系统请优先在系统应用中心管理 Docker 服务，避免系统升级冲突"
			}
		} else if env.PackageManager == "" && reason == "" {
			reason = "未识别受支持的包管理器（apt/dnf/yum/apk/zypper），请复制命令手动安装"
		}
		warning := ""
		if env.DiskDockerFree > 0 && env.DiskDockerFree < 2<<30 {
			warning = "检测到 /var/lib/docker 所在分区可用空间不足 2 GB，安装前请先清理磁盘。"
		}
		resp.Items = append(resp.Items, EnvRecommendation{
			ID:                   "docker",
			Category:             "docker",
			Title:                "安装 Docker 与 Compose",
			Status:               "missing",
			Severity:             "recommended",
			ActionLabel:          "一键安装",
			Summary:              "未检测到 Docker，将自动配置软件源并安装 Docker Engine 与 Compose v2 插件。",
			Impact:               "支持容器浏览、JAR 容器创建与发布、Compose 批量更新。",
			CanInstall:           reason == "",
			InstallBlockedReason: reason,
			PanelManaged:         panelOnly,
			Warning:              warning,
			ManualCommand:        dockerManualInstallCommand(env, resp.RecommendedMirror),
		})
	case "ready":
		if !env.ComposeAvailable {
			reason := globalBlock
			if env.PackageManager == "" && reason == "" {
				reason = "未识别受支持的包管理器，请复制命令手动补装 Compose 插件"
			}
			cmd := sudoWord + "apt-get update -y && " + sudoWord + "apt-get install -y docker-compose-plugin"
			if env.PackageManager == "dnf" || env.PackageManager == "yum" {
				cmd = fmt.Sprintf("%s%s install -y docker-compose-plugin", sudoWord, env.PackageManager)
			} else if env.PackageManager == "apk" {
				cmd = fmt.Sprintf("%sapk add docker-cli-compose", sudoWord)
			} else if env.PackageManager == "zypper" {
				cmd = fmt.Sprintf("%szypper --non-interactive install docker-compose", sudoWord)
			}
			resp.Items = append(resp.Items, EnvRecommendation{
				ID:                   "compose",
				Category:             "compose",
				Title:                "补装 Docker Compose v2",
				Status:               "missing",
				Severity:             "recommended",
				ActionLabel:          "补装插件",
				Summary:              "Docker 已就绪，但未检测到 docker compose v2 插件。",
				Impact:               "补装后即可支持 Compose 编排与批量发布。",
				CanInstall:           reason == "",
				InstallBlockedReason: reason,
				ManualCommand:        cmd,
			})
		}
	}

	// 宿主机与容器内均未发现 Web 服务时，再推荐安装 Nginx / OpenResty。
	if len(env.WebServers) == 0 && !env.ContainerWebDetected {
		portWarn := ""
		if env.Port80InUse || env.Port443InUse {
			ports := []string{}
			if env.Port80InUse {
				ports = append(ports, "80")
			}
			if env.Port443InUse {
				ports = append(ports, "443")
			}
			portWarn = fmt.Sprintf("检测到 %s 端口已被占用；自动安装不会停止现有进程，也不会强行抢占端口。", strings.Join(ports, " / "))
		}
		if len(panels) > 0 {
			resp.Items = append(resp.Items, EnvRecommendation{
				ID:                   "nginx",
				Category:             "web",
				Title:                fmt.Sprintf("在 %s 面板中安装 Web 服务", panelNames),
				Status:               "missing",
				Severity:             "optional",
				ActionLabel:          "面板管理",
				Summary:              fmt.Sprintf("检测到服务器已安装 %s，未发现 Nginx 或 OpenResty。", panelNames),
				Impact:               "为防止与面板配置目录及端口冲突，请前往面板应用商店安装 Nginx 或 OpenResty。",
				CanInstall:           false,
				InstallBlockedReason: fmt.Sprintf("已由 %s 托管，禁止通过宿主机包管理器直接安装", panelNames),
				PanelManaged:         true,
				Warning:              portWarn,
			})
		} else {
			nginxReason := globalBlock
			if env.PackageManager == "" && nginxReason == "" {
				nginxReason = "未识别受支持的包管理器，请复制命令手动安装 Nginx"
			}
			resp.Items = append(resp.Items, EnvRecommendation{
				ID:                   "nginx",
				Category:             "web",
				Title:                "安装宿主机 Nginx",
				Status:               "optional",
				Severity:             "optional",
				ActionLabel:          "安装 Nginx",
				Summary:              "未检测到 Nginx 或 OpenResty，安装后即可自动发现静态站点并发布 ZIP 前端包。",
				Impact:               "不会覆盖任何已有配置；若仅用于部署 JAR 容器可跳过。",
				CanInstall:           nginxReason == "",
				InstallBlockedReason: nginxReason,
				MutexGroup:           "web",
				Warning:              portWarn,
				ManualCommand:        webManualInstallCommand(env, "nginx"),
			})

			openrestyReason := globalBlock
			osID := strings.ToLower(env.OSId)
			supportedOpenResty := (env.PackageManager == "apt" && (osID == "ubuntu" || osID == "debian")) || env.PackageManager == "dnf" || env.PackageManager == "yum"
			if !supportedOpenResty && openrestyReason == "" {
				openrestyReason = "自动安装 OpenResty 仅支持 Debian / Ubuntu / RHEL 系系统，建议改用 Nginx 或容器部署"
			}
			resp.Items = append(resp.Items, EnvRecommendation{
				ID:                   "openresty",
				Category:             "web",
				Title:                "安装宿主机 OpenResty（与 Nginx 二选一）",
				Status:               "optional",
				Severity:             "optional",
				ActionLabel:          "安装 OpenResty",
				Summary:              "基于 Nginx 并内置 LuaJIT 扩展，从 openresty.org 官方源安装。",
				Impact:               "与宿主机 Nginx 互斥；不会覆盖任何已有站点配置。",
				CanInstall:           openrestyReason == "",
				InstallBlockedReason: openrestyReason,
				MutexGroup:           "web",
				Warning:              portWarn,
				ManualCommand:        webManualInstallCommand(env, "openresty"),
			})
		}
	}
	return resp
}

func (a *App) envRecommendationsHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	s, err := a.store.server(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	canInstall := a.userCanServer(r.Context(), u.ID, "server.env.install", s.ID)
	a.store.mu.RLock()
	var d *Discovery
	if cached, exists := a.store.state.Discoveries[s.ID]; exists {
		copyVal := cached
		d = &copyVal
	}
	a.store.mu.RUnlock()
	writeJSON(w, 200, buildEnvRecommendations(s, d, canInstall))
}

func (a *App) envInstallHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	s, err := a.store.server(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	if s.ReadOnly {
		fail(w, 403, "服务器为只读模式，不能执行环境安装或修复")
		return
	}
	var in struct {
		Actions   []string `json:"actions"`
		Mirror    string   `json:"mirror"`
		Confirmed bool     `json:"confirmed"`
	}
	if !decode(w, r, &in) {
		return
	}
	if !in.Confirmed {
		fail(w, 400, "请先核对将执行的环境安装或修复项并勾选确认")
		return
	}
	allowed := map[string]string{
		"docker_start":  "启动 Docker",
		"docker_group":  "修复 Docker 权限",
		"docker":        "安装 Docker 与 Compose",
		"compose":       "补装 Compose v2",
		"nginx":         "安装 Nginx",
		"openresty":     "安装 OpenResty",
	}
	actions := make([]string, 0, len(in.Actions))
	labels := make([]string, 0, len(in.Actions))
	for _, raw := range in.Actions {
		act := strings.TrimSpace(raw)
		label, exists := allowed[act]
		if !exists {
			fail(w, 400, "包含未授权的环境操作项："+act)
			return
		}
		if !slices.Contains(actions, act) {
			actions = append(actions, act)
			labels = append(labels, label)
		}
	}
	if len(actions) == 0 {
		fail(w, 400, "请至少选择一项环境操作")
		return
	}
	if slices.Contains(actions, "nginx") && slices.Contains(actions, "openresty") {
		fail(w, 400, "Nginx 与 OpenResty 默认占用同一组端口，请二选一")
		return
	}
	a.store.mu.RLock()
	var env *ServerEnvironment
	if cached, exists := a.store.state.Discoveries[s.ID]; exists && cached.Environment != nil {
		copyEnv := *cached.Environment
		env = &copyEnv
	}
	a.store.mu.RUnlock()
	if env != nil {
		if !env.IsRoot && !env.CanSudo {
			fail(w, 400, "当前 SSH 账号非 root 且未配置免密 sudo，请复制命令手动执行")
			return
		}
		panels := managedPanels(env)
		if (slices.Contains(actions, "nginx") || slices.Contains(actions, "openresty")) && len(panels) > 0 {
			fail(w, 400, fmt.Sprintf("检测到 %s 面板托管环境，为避免冲突请前往面板安装 Web 服务", strings.Join(panels, "、")))
			return
		}
		if slices.Contains(actions, "docker") && slices.Contains(panels, "飞牛") {
			fail(w, 400, "飞牛系统请前往系统应用中心管理 Docker 服务")
			return
		}
	}
	mirror := normalizeEnvMirror(strings.TrimSpace(in.Mirror), env)
	targetUser := s.Username
	if env != nil && strings.TrimSpace(env.User) != "" {
		targetUser = strings.TrimSpace(env.User)
	}
	params := map[string]any{
		"actions":    actions,
		"mirror":     mirror,
		"targetUser": targetUser,
	}
	targetName := "环境配置：" + strings.Join(labels, "、")
	a.startRemoteTask(w, s, u, "env_install", "environment", targetName, "install_env.py", params, 25*time.Minute)
}
