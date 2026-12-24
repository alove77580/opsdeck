// 作者：Lethe；创建日期：2026-12-24。
package app

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"path"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"autoship/internal/transport"
)

type createContainerPort struct {
	HostIP        string `json:"hostIp"`
	HostPort      int    `json:"hostPort"`
	ContainerPort int    `json:"containerPort"`
	Protocol      string `json:"protocol"`
}

type createContainerEnv struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

type createContainerRequest struct {
	Name          string                `json:"name"`
	ArtifactID    string                `json:"artifactId"`
	BaseImage     string                `json:"baseImage"`
	PullMissing   bool                  `json:"pullMissing"`
	DeployDir     string                `json:"deployDir"`
	ImageJarPath  string                `json:"imageJarPath"`
	Ports         []createContainerPort `json:"ports"`
	Network       string                `json:"network"`
	Mounts        []DirectoryMount      `json:"mounts"`
	Env           []createContainerEnv  `json:"env"`
	JVMArgs       string                `json:"jvmArgs"`
	RestartPolicy string                `json:"restartPolicy"`
	Healthcheck   string                `json:"healthcheck"`
	Confirmed     bool                  `json:"confirmed"`
}

type dockerNetworkInfo struct {
	Name   string `json:"name"`
	Driver string `json:"driver"`
	Scope  string `json:"scope"`
}

var (
	createImageRefPattern    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}$`)
	createEnvKeyPattern      = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)
	createBusinessImageRe    = regexp.MustCompile(`(?:^|/)autoship-(?:release|backup|script-backup)/`)
	createNetworkNamePattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)
)

// splitJVMArgs 安全解析 JVM 启动参数，拒绝 shell 元字符与换行，远端以 JSON 数组直传 ENTRYPOINT。
func splitJVMArgs(raw string) ([]string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, nil
	}
	if strings.ContainsAny(raw, "\x00\r\n$`|&;<>") {
		return nil, errors.New("JVM 参数不能包含换行或 $、`、|、&、;、<、> 等字符")
	}
	if strings.IndexFunc(raw, func(ch rune) bool {
		return unicode.IsControl(ch) && ch != '\t' || ch == '\u2028' || ch == '\u2029'
	}) >= 0 {
		return nil, errors.New("JVM 参数不能包含控制字符或 Unicode 换行分隔符")
	}
	var args []string
	var current strings.Builder
	var quote rune
	inToken := false
	for _, r := range raw {
		switch {
		case quote != 0:
			if r == quote {
				quote = 0
			} else {
				current.WriteRune(r)
			}
		case r == '\'' || r == '"':
			quote = r
			inToken = true
		case unicode.IsSpace(r):
			if inToken {
				args = append(args, current.String())
				current.Reset()
				inToken = false
			}
		default:
			current.WriteRune(r)
			inToken = true
		}
	}
	if quote != 0 {
		return nil, errors.New("JVM 参数引号未闭合")
	}
	if inToken {
		args = append(args, current.String())
	}
	for _, arg := range args {
		if arg == "" || arg == "-jar" {
			return nil, errors.New("JVM 参数不能包含空参数或另一个 -jar 入口")
		}
	}
	if len(args) > 40 {
		return nil, errors.New("JVM 参数数量不能超过 40 项")
	}
	return args, nil
}

// normalizeCreateContainerRequest 校验并补齐新增 JAR 容器请求的默认值，确保与现有 discover/release 规则兼容。
func normalizeCreateContainerRequest(in *createContainerRequest) ([]string, error) {
	if !in.Confirmed {
		return nil, errors.New("请确认新增容器参数后再提交")
	}
	in.Name = strings.TrimSpace(in.Name)
	if !composeServiceName.MatchString(in.Name) || strings.Contains(in.Name, "-autoship-") {
		return nil, errors.New("容器名称须为字母数字开头，仅含字母、数字、点、下划线或短横线，且不能包含 -autoship-")
	}
	in.ArtifactID = strings.TrimSpace(in.ArtifactID)
	if in.ArtifactID == "" {
		return nil, errors.New("请先上传或选择一个 JAR 安装包")
	}
	in.BaseImage = strings.TrimSpace(in.BaseImage)
	if !createImageRefPattern.MatchString(in.BaseImage) || in.BaseImage == "scratch" || createBusinessImageRe.MatchString(strings.ToLower(in.BaseImage)) {
		return nil, errors.New("请输入有效的 Java 基础镜像引用（禁止 scratch 或历史业务镜像前缀）")
	}
	in.DeployDir = strings.TrimSpace(in.DeployDir)
	if in.DeployDir == "" {
		in.DeployDir = "/opt/autoship-apps/" + in.Name
	}
	if !safeDirectory(in.DeployDir) || in.DeployDir == "/tmp" || in.DeployDir == "/var/tmp" || strings.HasPrefix(in.DeployDir, "/tmp/") || strings.HasPrefix(in.DeployDir, "/var/tmp/") {
		return nil, errors.New("部署目录必须是安全的持久化绝对路径，禁止系统目录、临时目录及特殊字符")
	}
	in.ImageJarPath = strings.TrimSpace(in.ImageJarPath)
	if in.ImageJarPath == "" {
		in.ImageJarPath = "/app/app.jar"
	}
	if !strings.HasPrefix(in.ImageJarPath, "/") || !strings.HasSuffix(in.ImageJarPath, ".jar") || path.Clean(in.ImageJarPath) != in.ImageJarPath || strings.ContainsAny(in.ImageJarPath, " \t\x00\r\n$\"'\\") {
		return nil, errors.New("镜像内 JAR 路径必须是以 / 开头且以 .jar 结尾的规范绝对路径")
	}
	for _, ch := range in.ImageJarPath {
		if unicode.IsControl(ch) || unicode.IsSpace(ch) {
			return nil, errors.New("镜像内 JAR 路径不能包含空白或控制字符")
		}
	}
	in.Network = strings.TrimSpace(in.Network)
	if in.Network == "" {
		in.Network = "bridge"
	}
	if strings.HasPrefix(in.Network, "container:") || !createNetworkNamePattern.MatchString(in.Network) {
		return nil, errors.New("Docker 网络名称无效或不支持共享其他容器网络")
	}
	in.RestartPolicy = strings.TrimSpace(in.RestartPolicy)
	if in.RestartPolicy == "" {
		in.RestartPolicy = "unless-stopped"
	}
	switch in.RestartPolicy {
	case "unless-stopped", "always", "on-failure", "no":
	default:
		return nil, errors.New("重启策略仅支持 unless-stopped、always、on-failure 或 no")
	}
	in.Healthcheck = strings.TrimSpace(in.Healthcheck)
	if strings.ContainsAny(in.Healthcheck, "\x00\r\n") || len(in.Healthcheck) > 512 {
		return nil, errors.New("健康检查命令不能包含换行且长度不超过 512 字符")
	}
	if in.Network == "host" {
		in.Ports = nil
	}
	if len(in.Ports) > 30 {
		return nil, errors.New("端口映射最多支持 30 项")
	}
	seenContainerPort := map[string]bool{}
	for i := range in.Ports {
		p := &in.Ports[i]
		p.HostIP = strings.TrimSpace(p.HostIP)
		if p.HostIP != "" && net.ParseIP(p.HostIP) == nil {
			return nil, errors.New("端口映射绑定 IP 格式无效")
		}
		if p.HostIP != "" {
			p.HostIP = net.ParseIP(p.HostIP).String()
		}
		p.Protocol = strings.ToLower(strings.TrimSpace(p.Protocol))
		if p.Protocol == "" {
			p.Protocol = "tcp"
		}
		if p.Protocol != "tcp" && p.Protocol != "udp" {
			return nil, errors.New("端口协议仅支持 tcp 或 udp")
		}
		if p.HostPort < 1 || p.HostPort > 65535 || p.ContainerPort < 1 || p.ContainerPort > 65535 {
			return nil, errors.New("端口号必须在 1 至 65535 之间")
		}
		if in.Network != "host" {
			ck := strconv.Itoa(p.ContainerPort) + "/" + p.Protocol
			for _, old := range in.Ports[:i] {
				if old.HostPort == p.HostPort && old.Protocol == p.Protocol && (old.HostIP == p.HostIP || old.HostIP == "" || p.HostIP == "" || old.HostIP == "::" || p.HostIP == "::" || old.HostIP == "0.0.0.0" && net.ParseIP(p.HostIP).To4() != nil || p.HostIP == "0.0.0.0" && net.ParseIP(old.HostIP).To4() != nil) {
					return nil, errors.New("存在重复或通配地址冲突的宿主机端口映射")
				}
			}
			if seenContainerPort[ck] {
				return nil, errors.New("存在重复的容器端口映射")
			}
			seenContainerPort[ck] = true
		}
	}
	if len(in.Env) > 64 {
		return nil, errors.New("环境变量最多支持 64 项")
	}
	seenEnv := map[string]bool{}
	for i := range in.Env {
		in.Env[i].Key = strings.TrimSpace(in.Env[i].Key)
		if !createEnvKeyPattern.MatchString(in.Env[i].Key) {
			return nil, errors.New("环境变量名称无效：" + in.Env[i].Key)
		}
		if seenEnv[in.Env[i].Key] {
			return nil, errors.New("环境变量名称重复：" + in.Env[i].Key)
		}
		if strings.ContainsAny(in.Env[i].Value, "\x00\r\n") {
			return nil, errors.New("环境变量取值不能包含换行或空字符：" + in.Env[i].Key)
		}
		seenEnv[in.Env[i].Key] = true
	}
	for i := range in.Mounts {
		in.Mounts[i].Source = strings.TrimSpace(in.Mounts[i].Source)
		in.Mounts[i].Target = strings.TrimSpace(in.Mounts[i].Target)
	}
	if err := validateDirectoryMounts(in.Mounts); err != nil {
		return nil, err
	}
	for _, m := range in.Mounts {
		if directoryOverlap(m.Source, in.DeployDir) {
			return nil, errors.New("宿主挂载目录不能与部署目录重叠：" + m.Source)
		}
		if directoryOverlap(m.Target, in.ImageJarPath) {
			return nil, errors.New("容器挂载目录不能遮挡镜像内 JAR：" + m.Target)
		}
	}
	return splitJVMArgs(in.JVMArgs)
}

func parseDockerNetworks(raw string) ([]dockerNetworkInfo, error) {
	lines := strings.Split(strings.TrimSpace(raw), "\n")
	out := []dockerNetworkInfo{}
	seen := map[string]bool{}
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var row struct {
			Name   string `json:"Name"`
			Driver string `json:"Driver"`
			Scope  string `json:"Scope"`
		}
		if err := json.Unmarshal([]byte(line), &row); err != nil {
			return nil, err
		}
		if row.Name == "" || seen[row.Name] || strings.HasPrefix(row.Name, "container:") {
			continue
		}
		seen[row.Name] = true
		out = append(out, dockerNetworkInfo{Name: row.Name, Driver: row.Driver, Scope: row.Scope})
	}
	return out, nil
}

// containerNetworksHTTP 只读读取目标服务器可用的 Docker 网络列表，不改动现有资源发现脚本。
func (a *App) containerNetworksHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	s, err := a.store.server(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	c, _, err := a.connect(ctx, s)
	if err != nil {
		if writeLocalCredentialsErrorIfNeeded(w, err) {
			return
		}
		fail(w, 502, "无法连接服务器读取 Docker 网络")
		return
	}
	defer c.Close()
	raw, err := transport.Run(ctx, c, "docker network ls --format '{{json .}}'", "", nil)
	if err != nil {
		fail(w, 502, "读取 Docker 网络失败，请检查 Docker 服务及账号权限")
		return
	}
	networks, err := parseDockerNetworks(raw)
	if err != nil {
		fail(w, 502, "Docker 网络列表格式无效")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, networks)
}

// createContainerHTTP 基于已上传的 JAR 创建全新可管理容器，并自动写入后续「发布 JAR」所需的标签和配方。
func (a *App) createContainerHTTP(w http.ResponseWriter, r *http.Request) {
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
		fail(w, 403, "服务器处于只读模式，不能新增容器")
		return
	}
	if a.localToken != "" && strings.TrimSpace(s.Secret) == "" {
		writeLocalCredentialsErrorIfNeeded(w, LocalCredentialsRequiredError{ServerID: s.ID})
		return
	}
	var in createContainerRequest
	if !decode(w, r, &in) {
		return
	}
	jvmArgs, err := normalizeCreateContainerRequest(&in)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	var artifact Artifact
	a.store.mu.Lock()
	for _, candidate := range a.store.state.Artifacts {
		if candidate.ID == in.ArtifactID && resourceBelongsToWorkspace(candidate.WorkspaceID, requestWorkspaceID(r)) {
			artifact = candidate
			break
		}
	}
	a.store.mu.Unlock()
	if artifact.ID == "" || artifact.Kind != "jar" {
		if isCloudMode() && artifact.ID == "" {
			fail(w, 404, "安装包不存在或无权访问")
			return
		}
		fail(w, 400, "请选择有效的 JAR 安装包")
		return
	}
	jarPath := path.Join(in.DeployDir, in.Name+".jar")
	// 不设置 BackupPath：新建容器没有旧版本可回滚，避免任务详情误显示「恢复发布前版本」。
	t := Task{
		ID:              newID(),
		WorkspaceID:     s.WorkspaceID,
		ServerID:        s.ID,
		ServerName:      s.Name,
		Kind:            "container",
		Target:          in.Name,
		TargetName:      "创建容器：" + in.Name,
		JarPath:         jarPath,
		ArtifactID:      artifact.ID,
		DirectoryMounts: append([]DirectoryMount(nil), in.Mounts...),
		Status:          "queued",
		Actor:           u.Username,
		ActorID:         u.ID,
		Created:         time.Now(),
		Events:          []Event{{At: time.Now(), Message: "已确认新增 JAR 容器参数，等待上传安装包并构建启动"}},
	}
	if err = a.reserve(t, ""); err != nil {
		fail(w, 409, err.Error())
		return
	}
	go a.runCreateContainerTask(s, t, u, artifact, in, jvmArgs)
	writeJSON(w, 202, t)
}

func (a *App) runCreateContainerTask(s Server, t Task, u User, artifact Artifact, in createContainerRequest, jvmArgs []string) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Hour)
	defer cancel()
	if err := a.updateTask(t.ID, func(x *Task) { x.Status = "running" }); err != nil {
		a.taskUpdateFailed(t.ID, err)
		return
	}
	latest, err := a.store.server(s.ID)
	if err != nil || latest.ReadOnly || !reflect.DeepEqual(latest, s) {
		a.finish(t.ID, "failed", "服务器配置已变化，未开始创建容器，请重新确认")
		return
	}
	if !a.userCanServer(context.Background(), u.ID, "container.release", s.ID) {
		a.finish(t.ID, "failed", "发起账号已删除或已失去容器发布权限，未执行创建")
		return
	}
	client, creds, err := a.connect(ctx, s)
	if err != nil {
		a.finish(t.ID, "failed", "SSH 连接失败，未开始创建容器")
		return
	}
	defer client.Close()

	// 创建前重新发现网站及暂存候选；发现失败必须停止，不能用空白或过期网站范围执行写入。
	discovery, err := a.discover(ctx, s)
	if err != nil {
		a.finish(t.ID, "failed", "创建前资源发现失败，未执行远端写入")
		return
	}
	if err = a.store.saveDiscovery(s, discovery); err != nil {
		a.finish(t.ID, "failed", "发现期间服务器配置已变化，未执行远端写入")
		return
	}
	stageRoot := s.BackupDir
	if stageRoot == "" && len(discovery.Backups) > 0 {
		stageRoot = discovery.Backups[0].Path
	}
	if stageRoot == "" {
		a.finish(t.ID, "failed", "没有可用的持久化暂存/备份目录，请先在服务器设置中配置备份目录")
		return
	}
	sitePaths := []string{}
	for _, site := range discovery.Sites {
		if site.RealPath != "" {
			sitePaths = append(sitePaths, site.RealPath)
		}
	}
	// 使用 create-<taskId> 子目录避免混入发布备份列表，任务结束时由远端脚本自动清理。
	stageText, err := transport.Run(ctx, client, remoteCommand("container_create.py"), payload(map[string]any{
		"action":    "prepare",
		"stageRoot": stageRoot,
		"serverId":  s.ID,
		"taskId":    t.ID,
		"sitePaths": sitePaths,
		"required":  artifact.Size + (64 << 20),
	}), nil)
	if err != nil {
		a.finish(t.ID, "interrupted", "无法确认远端暂存目录创建结果，请核对本次暂存资源")
		return
	}
	var stage struct {
		Directory string `json:"directory"`
		Device    uint64 `json:"device"`
		Inode     uint64 `json:"inode"`
	}
	if json.Unmarshal([]byte(stageText), &stage) != nil || stage.Directory != path.Join(stageRoot, s.ID, "create-"+t.ID) || stage.Inode == 0 {
		a.finish(t.ID, "interrupted", "远端暂存目录结果异常，已中止创建，请核对暂存资源")
		return
	}
	stageDir := stage.Directory
	defer func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		if _, cleanupErr := transport.Run(cleanupCtx, client, remoteCommand("container_create.py"), payload(map[string]any{
			"action": "cleanup", "stageRoot": stageRoot, "stageDir": stageDir,
			"stageDevice": stage.Device, "stageInode": stage.Inode,
			"serverId": s.ID, "taskId": t.ID, "sitePaths": sitePaths,
		}), nil); cleanupErr != nil {
			a.event(t.ID, "远端暂存目录未能确认清理，请核对本次 create-"+t.ID+" 目录")
		}
	}()
	started, sampled := time.Now(), time.Now()
	var sampledBytes int64
	a.transferProgress(t.ID, TransferProgress{Total: artifact.Size, Started: started, Updated: started})
	if err = transport.UploadWithProgress(ctx, client, filepath.Join(a.store.dir, "uploads", artifact.ID), stageDir+"/artifact", func(sent int64, complete bool) {
		now := time.Now()
		if !complete && now.Sub(sampled) < 500*time.Millisecond {
			return
		}
		elapsed := now.Sub(sampled).Seconds()
		a.transferProgress(t.ID, TransferProgress{Sent: sent, Total: artifact.Size, BytesPerSecond: transferSpeed(sent-sampledBytes, elapsed), Started: started, Updated: now, Complete: complete})
		sampled, sampledBytes = now, sent
	}); err != nil {
		a.finish(t.ID, "interrupted", "JAR 安装包传输失败，未开始创建容器；请核对远端暂存目录")
		return
	}
	// 大文件传输期间账号授权、维护状态与服务器配置可能变化，开始构建前再次复核。
	latest, err = a.store.server(s.ID)
	a.store.mu.Lock()
	maintenanceErr := a.releaseMaintenanceLocked(s.ID)
	a.store.mu.Unlock()
	if err != nil || latest.ReadOnly || !reflect.DeepEqual(latest, s) || maintenanceErr != nil || !a.userCanServer(ctx, u.ID, "container.release", s.ID) {
		a.finish(t.ID, "interrupted", "传输期间授权、维护状态或服务器配置已变化，未开始创建；请核对远端暂存目录")
		return
	}
	a.event(t.ID, "JAR 安装包已上传至远端暂存目录，开始校验、构建镜像并启动容器")

	params := map[string]any{
		"taskId":        t.ID,
		"serverId":      s.ID,
		"stageDir":      stageDir,
		"stageRoot":     stageRoot,
		"stageDevice":   stage.Device,
		"stageInode":    stage.Inode,
		"sha256":        artifact.SHA256,
		"size":          artifact.Size,
		"name":          in.Name,
		"baseImage":     in.BaseImage,
		"pullMissing":   in.PullMissing,
		"deployDir":     in.DeployDir,
		"imageJarPath":  in.ImageJarPath,
		"ports":         in.Ports,
		"network":       in.Network,
		"mounts":        in.Mounts,
		"env":           in.Env,
		"jvmArgs":       jvmArgs,
		"restartPolicy": in.RestartPolicy,
		"healthcheck":   in.Healthcheck,
		"sitePaths":     sitePaths,
	}
	writer := &eventWriter{a: a, id: t.ID, secrets: []string{creds.Password, creds.PrivateKey, creds.Passphrase}}
	_, err = transport.Run(ctx, client, remoteCommand("container_create.py"), payload(params), writer)
	writer.flush()
	writer.mu.Lock()
	result := writer.result
	writer.mu.Unlock()
	status := remoteTaskStatus("container", result, err)
	if err != nil {
		a.finish(t.ID, status, "创建容器任务失败或连接中断；请核对远端容器及目录状态")
		return
	}
	a.finish(t.ID, status, "")
}
