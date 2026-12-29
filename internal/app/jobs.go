// 作者：Lethe；创建日期：2026-10-12。
package app

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"autoship/internal/transport"
	"golang.org/x/crypto/ssh"
)

//go:embed remote/*.py
var scripts embed.FS

func quote(s string) string { return "'" + strings.ReplaceAll(s, "'", "'\"'\"'") + "'" }
func bundledReleaseScript() string {
	raw, err := scripts.ReadFile("remote/release.py")
	if err != nil {
		panic(err)
	}
	helper, err := scripts.ReadFile("remote/container_runtime.py")
	if err != nil {
		panic(err)
	}
	mountHelper, err := scripts.ReadFile("remote/directory_mounts.py")
	if err != nil {
		panic(err)
	}
	cleanupHelper, err := scripts.ReadFile("remote/runtime_cleanup.py")
	if err != nil {
		panic(err)
	}
	buildHelper, err := scripts.ReadFile("remote/image_build.py")
	if err != nil {
		panic(err)
	}
	helper = append(append(helper, '\n'), mountHelper...)
	helper = append(append(helper, '\n'), cleanupHelper...)
	helper = append(append(helper, '\n'), buildHelper...)
	return string(append(append(helper, '\n'), raw...))
}

func remoteCommand(script string) string {
	raw, err := scripts.ReadFile("remote/" + script)
	if err != nil {
		panic(err)
	}
	if script == "discover.py" || script == "release.py" || script == "rollback.py" || script == "repair_build.py" || script == "container_create.py" {
		helper, err := scripts.ReadFile("remote/container_runtime.py")
		if err != nil {
			panic(err)
		}
		mountHelper, err := scripts.ReadFile("remote/directory_mounts.py")
		if err != nil {
			panic(err)
		}
		cleanupHelper, err := scripts.ReadFile("remote/runtime_cleanup.py")
		if err != nil {
			panic(err)
		}
		buildHelper, err := scripts.ReadFile("remote/image_build.py")
		if err != nil {
			panic(err)
		}
		helper = append(append(helper, '\n'), mountHelper...)
		helper = append(append(helper, '\n'), cleanupHelper...)
		helper = append(append(helper, '\n'), buildHelper...)
		if script == "discover.py" {
			envHelper, err := scripts.ReadFile("remote/probe_env.py")
			if err != nil {
				panic(err)
			}
			nginxHelper, err := scripts.ReadFile("remote/probe_nginx.py")
			if err != nil {
				panic(err)
			}
			helper = append(append(helper, '\n'), envHelper...)
			helper = append(append(helper, '\n'), nginxHelper...)
		}
		raw = append(append(helper, '\n'), raw...)
	}
	return "python3 -u -c " + quote(string(raw))
}
func payload(v any) string { raw, _ := json.Marshal(v); return string(raw) }
func (a *App) connect(ctx context.Context, s Server) (*ssh.Client, Credentials, error) {
	if a.localToken != "" && strings.TrimSpace(s.Secret) == "" {
		return nil, Credentials{}, LocalCredentialsRequiredError{ServerID: s.ID}
	}
	c, err := a.store.decrypt(s.Secret)
	if err != nil {
		return nil, c, err
	}
	client, err := transport.Connect(ctx, transport.Config{Host: s.Host, Port: s.Port, Username: s.Username, Fingerprint: s.Fingerprint, Password: c.Password, PrivateKey: c.PrivateKey, Passphrase: c.Passphrase})
	return client, c, err
}
func (a *App) discover(ctx context.Context, s Server) (Discovery, error) {
	var d Discovery
	c, _, err := a.connect(ctx, s)
	if err != nil {
		return d, err
	}
	defer c.Close()
	// 已绑定的脚本只作为配方读取来源，不执行脚本，也不向发现脚本传递正文或凭据。
	scriptPaths := []string{}
	a.store.mu.Lock()
	for _, script := range a.store.state.Scripts {
		if script.ServerID == s.ID {
			scriptPaths = append(scriptPaths, script.Path)
		}
	}
	a.store.mu.Unlock()
	extraBackupDirs := parseExtraBackupDirs(os.Getenv("AUTOSHIP_EXTRA_BACKUP_DIRS"))
	text, err := transport.Run(ctx, c, remoteCommand("discover.py"), payload(map[string]any{
		"jarDirs":          s.jarDirectories(),
		"backupDir":        s.BackupDir,
		"scriptPaths":      scriptPaths,
		"allowedSiteRoots": s.AllowedSiteRoots,
		"manualSites":      s.ManualSites,
		"extraBackupDirs":  extraBackupDirs,
	}), nil)
	if err != nil {
		return d, errors.New("发现失败，请检查 Python 3、目录权限和 Docker 访问权限")
	}
	if err = parseDiscovery(text, &d); err != nil {
		return d, errors.New("服务器返回的发现结果无效")
	}
	a.store.mu.Lock()
	for i := range d.Sites {
		d.Sites[i].Note = a.store.state.SiteNotes[s.ID][d.Sites[i].ID]
	}
	a.store.mu.Unlock()
	d.RecommendedJarConcurrency = recommendedJarConcurrency(d.Resources)
	d.At = time.Now()
	return d, nil
}

func parseDiscovery(text string, result *Discovery) error {
	const begin = "AUTOSHIP_DISCOVERY_BEGIN\n"
	const end = "\nAUTOSHIP_DISCOVERY_END"
	if start := strings.LastIndex(text, begin); start >= 0 {
		text = text[start+len(begin):]
		stop := strings.Index(text, end)
		if stop < 0 {
			return errors.New("发现数据不完整")
		}
		text = text[:stop]
	}
	// 必需列表必须存在，避免把登录提示或其他 JSON 当作空的发现结果。
	var fields map[string]json.RawMessage
	if err := json.Unmarshal([]byte(text), &fields); err != nil {
		return err
	}
	for _, key := range []string{"sites", "containers", "images", "backups", "warnings"} {
		value := strings.TrimSpace(string(fields[key]))
		if !strings.HasPrefix(value, "[") {
			return fmt.Errorf("发现结果缺少有效列表：%s", key)
		}
	}
	return json.Unmarshal([]byte(text), result)
}
func (a *App) updateTask(id string, fn func(*Task)) error {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	for i := range a.store.state.Tasks {
		if a.store.state.Tasks[i].ID == id {
			if err := a.store.ensureTaskEventsLocked(&a.store.state.Tasks[i]); err != nil {
				return err
			}
			previous := a.store.state.Tasks[i]
			a.store.state.Tasks[i].Events = append([]Event(nil), previous.Events...)
			current := &a.store.state.Tasks[i]
			fn(current)
			if previous.Status == "queued" && current.Status == "running" && current.Started == nil {
				now := time.Now()
				current.Started = &now
			}
			if err := a.store.saveLocked(); err != nil {
				a.store.state.Tasks[i] = previous
				return err
			}
			if previous.Database != nil && previous.Database.NeedsReview && current.Database != nil && !current.Database.NeedsReview && previous.Status == current.Status {
				a.signalDatabaseQueueLocked(current.Database.ConnectionID)
			}
			if previous.Status != a.store.state.Tasks[i].Status {
				a.signalReleaseQueueLocked(previous.ServerID)
				if current.Database != nil {
					a.signalDatabaseQueueLocked(current.Database.ConnectionID)
				}
			}
			return nil
		}
	}
	return errors.New("任务不存在")
}

// event 只追加该任务的日志文件，不重写 state.json；写盘失败时日志仍保留在内存，下次保存时整体补写。
func (a *App) event(id, message string) {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	for i := range a.store.state.Tasks {
		if a.store.state.Tasks[i].ID == id {
			if err := a.store.appendEventLocked(&a.store.state.Tasks[i], Event{At: time.Now(), Message: message}); err != nil {
				log.Printf("任务 %s 步骤日志保存失败：%v", id, err)
			} else if taskLogsEvictable(a.store.state.Tasks[i]) {
				a.store.compactTaskEventsLocked()
			}
			return
		}
	}
}
func (a *App) task(id string) (Task, error) {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	for i := range a.store.state.Tasks {
		if a.store.state.Tasks[i].ID == id {
			if err := a.store.ensureTaskEventsLocked(&a.store.state.Tasks[i]); err != nil {
				return Task{}, err
			}
			t := a.store.state.Tasks[i]
			t.Events = append([]Event(nil), t.Events...)
			a.store.compactTaskEventsLocked()
			t.Status = releaseStatus(t)
			return t, nil
		}
	}
	return Task{}, errors.New("任务不存在")
}
func activeStatus(status string) bool {
	return status == "running" || status == "queued" || status == "interrupted"
}

// reserve 把互斥检查和任务持久化放在同一个临界区，避免两个请求同时通过检查。
func (a *App) reserve(task Task, allowInterrupted string) error {
	return a.reserveTasks([]Task{task}, allowInterrupted)
}

// 预留与定时激活共用存储锁，维护状态无法确认时也先等待。
func (a *App) releaseMaintenanceLocked(serverID string) error {
	if _, err := os.Stat(filepath.Join(a.store.dir, "maintenance.lock")); !os.IsNotExist(err) {
		return errors.New("工具正在升级维护或无法确认维护状态，暂不接受新的发布或恢复任务")
	}
	if a.backupBusy[serverID] {
		return errors.New("该服务器正在维护备份，请稍后重试")
	}
	return nil
}

// reserveTasks 一次校验并保存整批任务，避免部分受理或安装包被并发清理。
func (a *App) reserveTasks(tasks []Task, allowInterrupted string) error {
	return a.reserveTasksInternal(tasks, allowInterrupted, false)
}

func (a *App) reserveReleaseTasks(tasks []Task) error {
	return a.reserveTasksInternal(tasks, "", true)
}

func (a *App) reserveTasksInternal(tasks []Task, allowInterrupted string, enqueue bool) error {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	for taskIndex, task := range tasks {
		if isCloudMode() {
			wsID := ""
			for _, s := range a.store.state.Servers {
				if s.ID == task.ServerID {
					wsID = s.WorkspaceID
					break
				}
			}
			if task.ServerID == "" && task.Database != nil {
				for _, d := range a.store.state.Databases {
					if d.ID == task.Database.ConnectionID {
						wsID = d.WorkspaceID
						break
					}
				}
			}
			if wsID == "" {
				return errors.New("任务缺少有效的所属工作区")
			}
			task.WorkspaceID = wsID
			tasks[taskIndex].WorkspaceID = wsID
			if task.ArtifactID != "" {
				found := false
				for _, v := range a.store.state.Artifacts {
					if v.ID == task.ArtifactID && v.WorkspaceID == wsID {
						found = true
						break
					}
				}
				if !found {
					return errors.New("安装包不存在或不属于当前工作区")
				}
			}
		}
		for _, other := range tasks[:taskIndex] {
			if task.ServerID == other.ServerID && sameJarTarget(task, other) {
				return errors.New("同一容器或 JAR 文件不能重复发布")
			}
		}
		if enqueue && (!isReleaseTask(task) || (task.Status != "queued" && task.Status != "scheduled")) {
			return errors.New("只有网站和 JAR 发布任务可以加入发布队列")
		}
		// 发布请求读取安装包后可能经过较长的资源发现；预留时再次核对，避免与删除并发。
		if task.ArtifactID != "" {
			available := false
			for _, artifact := range a.store.state.Artifacts {
				if artifact.ID == task.ArtifactID {
					filename, err := a.store.artifactFilename(artifact.ID)
					if err == nil {
						info, statErr := os.Lstat(filename)
						available = statErr == nil && info.Mode().IsRegular()
					}
					break
				}
			}
			if !available {
				return errors.New("安装包已删除或文件不可用，请刷新仓库重新选择")
			}
		}
		if err := a.releaseMaintenanceLocked(task.ServerID); err != nil {
			return err
		}
		// 恢复请求读取任务之后，备份可能已被清理，预留任务时再次核对。
		if task.OriginalTask != "" {
			available := false
			for _, original := range a.store.state.Tasks {
				if original.ID == task.OriginalTask && original.BackupPath != "" && original.BackupDeletedAt == nil {
					available = true
				}
			}
			if !available {
				return errors.New("原任务备份已删除，无法恢复")
			}
		}
		recovering := false
		for _, t := range a.store.state.Tasks {
			if t.ID == allowInterrupted && t.ServerID == task.ServerID && t.Status == "interrupted" {
				recovering = true
			}
		}
		for _, t := range a.store.state.Tasks {
			if task.Status != "scheduled" && t.ServerID == task.ServerID && activeStatus(t.Status) && !(t.ID == allowInterrupted && t.Status == "interrupted") {
				if enqueue && sameJarTarget(task, t) {
					return a.jarConflictMessageLocked(t)
				}
				if enqueue && parallelReleaseTask(task) && parallelReleaseTask(t) && !sameParallelTarget(task, t, a.store.state.Discoveries[task.ServerID].Sites) {
					continue
				}
				if enqueue && t.Status != "interrupted" {
					continue
				}
				// 中断恢复优先于暂停的发布队列，避免排队任务反过来阻止人工恢复。
				if recovering && task.Kind == "rollback" && t.Status == "queued" && isReleaseTask(t) {
					continue
				}
				return errors.New("该服务器有运行或未核对的中断任务，请先处理")
			}
		}
	}
	previous := len(a.store.state.Tasks)
	for i := range tasks {
		tasks[i].ActorName = a.actorDisplayLocked(tasks[i].ActorID, tasks[i].Actor)
	}
	a.store.state.Tasks = append(a.store.state.Tasks, tasks...)
	if err := a.store.saveLocked(); err != nil {
		a.store.state.Tasks = a.store.state.Tasks[:previous]
		return err
	}
	return nil
}

type eventWriter struct {
	mu         sync.Mutex
	buffer     string
	discarding bool // 超长行已截断，丢弃后续分片直到换行
	a          *App
	id         string
	secrets    []string
	result     string
}

func (w *eventWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.buffer += string(p)
	for {
		i := strings.IndexByte(w.buffer, '\n')
		if i < 0 {
			if w.discarding {
				w.buffer = ""
			} else if len(w.buffer) > 8192 {
				w.discarding = true
				w.line(w.buffer[:utf8Prefix(w.buffer, 8192)])
				w.buffer = ""
			}
			break
		}
		if !w.discarding {
			w.line(w.buffer[:i])
		}
		w.discarding = false
		w.buffer = w.buffer[i+1:]
	}
	return len(p), nil
}

// utf8Prefix 返回不会切断 UTF-8 字符的字节边界。
func utf8Prefix(text string, limit int) int {
	if len(text) <= limit {
		return len(text)
	}
	for limit > 0 && !utf8.RuneStart(text[limit]) {
		limit--
	}
	return limit
}

// flush 提交远程输出中没有换行的尾部日志与结果。
func (w *eventWriter) flush() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.buffer != "" && !w.discarding {
		w.line(strings.ToValidUTF8(w.buffer, "�"))
		w.buffer = ""
	}
}

func (w *eventWriter) line(line string) {
	var msg struct {
		Message string `json:"message"`
		Status  string `json:"status"`
	}
	if json.Unmarshal([]byte(line), &msg) == nil {
		if msg.Status != "" {
			w.result = msg.Status
		}
		line = msg.Message
	}
	if strings.TrimSpace(line) == "" {
		return
	}
	for _, secret := range w.secrets {
		if secret != "" {
			line = strings.ReplaceAll(line, secret, "[已隐藏]")
			// 超长行可能在凭据中间截断，残留的凭据前缀也不能写入日志。
			if w.discarding {
				for size := min(len(secret)-1, len(line)); size > 0; size-- {
					if strings.HasSuffix(line, secret[:size]) {
						line = line[:len(line)-size] + "[已隐藏]"
						break
					}
				}
			}
		}
	}
	if len(line) > 2000 {
		line = line[:utf8Prefix(line, 2000)]
	}
	w.a.event(w.id, line)
}

func (a *App) runRelease(s Server, t Task, artifact Artifact, d Discovery, site *Site, container *Container) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Hour)
	defer cancel()
	if err := a.updateTask(t.ID, func(x *Task) { x.Status = "running" }); err != nil {
		a.taskUpdateFailed(t.ID, err)
		return
	}
	client, creds, err := a.connect(ctx, s)
	if err != nil {
		a.finish(t.ID, "failed", "SSH 连接失败，未开始远端发布")
		return
	}
	defer client.Close()
	backup := s.BackupDir
	if backup == "" && len(d.Backups) > 0 {
		backup = d.Backups[0].Path
	}
	if backup == "" {
		a.finish(t.ID, "failed", "没有合适的备份目录")
		return
	}
	paths := []string{}
	for _, x := range d.Sites {
		if x.Valid {
			paths = append(paths, x.RealPath)
		}
	}
	var reuse *jarReuseCandidate
	if t.ReuseTaskID != "" {
		if container == nil {
			a.finish(t.ID, "failed", "只有容器 JAR 发布支持复用远端包，未执行发布")
			return
		}
		rows, reuseErr := a.jarReuseCandidates(s.ID, jarReuseItem{Target: t.Target, ArtifactID: artifact.ID, ExpectedContainerID: container.ID}, t.ReuseTaskID)
		if reuseErr != nil || len(rows) != 1 {
			a.finish(t.ID, "failed", "复用来源记录已失效，请重新检查；未擅自重新传输")
			return
		}
		reuse = &rows[0]
	}
	required := artifact.Size + artifact.Expanded + (64 << 20)
	if artifact.Kind == "jar" {
		// JAR 作为完整文件参与构建，不在远端解压，不能按解压体积多预留一份空间。
		required = artifact.Size + (64 << 20)
	}
	if reuse != nil {
		// 硬链接不重新分配包内容；跨盘复制会另查包体空间，release.py 继续核对旧版备份和构建空间。
		required = 64 << 20
	}
	prep := map[string]any{"backupDir": backup, "serverId": s.ID, "taskId": t.ID, "sitePaths": paths, "required": required}
	text, err := transport.Run(ctx, client, remoteCommand("prepare.py"), payload(prep), nil)
	if err != nil {
		a.finish(t.ID, "failed", "备份目录检查或创建失败；未替换目标文件")
		return
	}
	dir := strings.TrimSpace(text)
	if !strings.HasPrefix(dir, strings.TrimRight(backup, "/")+"/") {
		a.finish(t.ID, "interrupted", "远端备份目录结果异常，需人工核对")
		return
	}
	if err = a.updateTask(t.ID, func(x *Task) { x.BackupPath = dir }); err != nil {
		a.taskUpdateFailed(t.ID, err)
		return
	}
	a.event(t.ID, "备份位置："+dir)
	if reuse != nil {
		_, err = transport.Run(ctx, client, remoteCommand("jar_reuse.py"), payload(map[string]any{"action": "reuse", "candidate": reuse, "directory": dir, "newTaskId": t.ID}), nil)
		if err != nil {
			a.finish(t.ID, "failed", "远端包再次校验或复用失败，请重新检查来源、磁盘及容器状态；未重新传输，未替换目标文件")
			return
		}
		a.event(t.ID, "已复用远端安装包（来源任务："+t.ReuseTaskID+"），跳过网络传输；正在远端重新校验 SHA-256，本次备份独立创建")
	} else {
		started, sampled := time.Now(), time.Now()
		var sampledBytes int64
		a.transferProgress(t.ID, TransferProgress{Total: artifact.Size, Started: started, Updated: started})
		if err = transport.UploadWithProgress(ctx, client, filepath.Join(a.store.dir, "uploads", artifact.ID), dir+"/artifact", func(sent int64, complete bool) {
			now := time.Now()
			if !complete && now.Sub(sampled) < 500*time.Millisecond {
				return
			}
			elapsed := now.Sub(sampled).Seconds()
			speed := transferSpeed(sent-sampledBytes, elapsed)
			a.transferProgress(t.ID, TransferProgress{Sent: sent, Total: artifact.Size, BytesPerSecond: speed, Started: started, Updated: now, Complete: complete})
			sampled, sampledBytes = now, sent
		}); err != nil {
			a.finish(t.ID, "failed", "文件传输失败，未替换目标文件")
			return
		}
		a.event(t.ID, "安装包已传输，正在远端重新校验 SHA-256")
	}
	if t.Database != nil && t.Database.Phase == "before" {
		if err := a.runReleaseDatabase(t); err != nil {
			a.finish(t.ID, "failed", "数据库变更未完成，未发布应用："+err.Error())
			return
		}
	}
	params := map[string]any{"directory": dir, "serverId": s.ID, "taskId": t.ID, "kind": t.Kind, "sha256": artifact.SHA256, "size": artifact.Size, "expanded": artifact.Expanded, "archiveRoot": artifact.Root}
	if site != nil {
		params["logicalPath"] = site.Path
		params["realPath"] = site.RealPath
		params["allowedRoot"] = site.AllowedRoot
	}
	if container != nil {
		params["container"] = container
		params["jarPath"] = container.JarPath
		params["directoryMounts"] = t.DirectoryMounts
		params["uploadDir"] = t.UploadDir
	}
	w := &eventWriter{a: a, id: t.ID, secrets: []string{creds.Password, creds.Passphrase, creds.PrivateKey}}
	_, err = transport.Run(ctx, client, remoteCommand("release.py"), payload(params), w)
	w.flush()
	w.mu.Lock()
	result := w.result
	w.mu.Unlock()
	if err != nil || result == "" {
		a.finish(t.ID, "interrupted", "连接或任务执行中断，远端可能已操作；请先核对远端结果，不会自动重复发布")
		return
	}
	if result != "succeeded" && result != "failed" && result != "rolled_back" && result != "interrupted" {
		result = "interrupted"
	}
	if result == "succeeded" && t.Database != nil && t.Database.Phase == "after" {
		if err := a.runReleaseDatabase(t); err != nil {
			a.finish(t.ID, "partial", "应用已发布并通过检查，但数据库变更未完成："+err.Error())
			return
		}
	}
	a.finish(t.ID, result, "")
}
func (a *App) finish(id, status, message string) {
	var completed Task
	changed := false
	err := a.updateTask(id, func(t *Task) {
		// 任务在数据库步骤开始前结束时，标记为未执行，避免页面一直显示等待。
		if t.Database != nil && t.Database.Status == "pending" {
			next := *t.Database
			next.Status = "skipped"
			t.Database = &next
		}
		if status == "succeeded" {
			status = releaseStatus(Task{Kind: t.Kind, Status: status, Database: t.Database})
		}
		if t.Kind == "database" && t.Database != nil && t.Database.NeedsReview {
			status = "interrupted"
		}
		changed = t.Status != status
		t.Status = status
		now := time.Now()
		// 后续恢复或人工核对不得把原任务的耗时延长到此次操作的结束时间。
		if t.Finished == nil {
			t.Finished = &now
		}
		if message != "" {
			t.Events = append(t.Events, Event{At: now, Message: message})
		}
		completed = *t
	})
	if err != nil {
		a.forceTaskTerminal(id, status, "任务终态持久化失败，请检查本地存储", err)
		return
	}
	if changed {
		// 通知在状态保存成功后独立发送，渠道故障不会阻塞发布或修改发布结果。
		channels := a.notificationSnapshot()
		if len(channels) > 0 {
			go a.notifyTask(completed, channels)
		}
	}
}

// validateSiteScope 要求用户看到的目标和共用范围与最新发现结果完全一致。
func validateSiteScope(site Site, expectedPath string, expectedShared []string) error {
	got := append([]string(nil), site.Shared...)
	want := append([]string(nil), expectedShared...)
	slices.Sort(got)
	slices.Sort(want)
	if site.RealPath != expectedPath || !slices.Equal(got, want) {
		return errors.New("网站真实目录或共用范围已变化，请重新发现并确认")
	}
	return nil
}

// taskUpdateFailed 仅用于远端尚未变更目标的执行入口和准备阶段。
func (a *App) taskUpdateFailed(id string, err error) {
	a.forceTaskTerminal(id, "failed", "任务状态保存失败，已停止后续执行；请检查本地存储", err)
}

// forceTaskTerminal 写盘失败也保留内存终态并通知队列；中断任务仍遵守人工核对边界。
func (a *App) forceTaskTerminal(id, status, message string, cause error) {
	log.Printf("任务 %s 状态更新失败：%v", id, cause)
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	for i := range a.store.state.Tasks {
		t := &a.store.state.Tasks[i]
		if t.ID != id {
			continue
		}
		now := time.Now()
		t.Status = status
		if t.Finished == nil {
			t.Finished = &now
		}
		t.Events = append(append([]Event(nil), t.Events...), Event{At: now, Message: message})
		if t.Database != nil && t.Database.Status == "pending" {
			next := *t.Database
			next.Status = "skipped"
			t.Database = &next
		}
		a.signalReleaseQueueLocked(t.ServerID)
		if t.Database != nil {
			a.signalDatabaseQueueLocked(t.Database.ConnectionID)
		}
		if err := a.store.saveLocked(); err != nil {
			log.Printf("任务 %s 兜底终态保存失败，已保留内存终态：%v", id, err)
		}
		return
	}
}
