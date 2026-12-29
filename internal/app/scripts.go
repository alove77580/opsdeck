// 作者：Lethe；创建日期：2026-10-15。
package app

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"autoship/internal/transport"
	"golang.org/x/crypto/ssh"
)

type RemoteScript struct {
	WorkspaceID string `json:"workspaceId,omitempty"` // 资源所属工作区

	ID       string    `json:"id"`       // 脚本绑定编号
	ServerID string    `json:"serverId"` // 已配置服务器编号
	Name     string    `json:"name"`     // 显示名称
	Path     string    `json:"path"`     // 已核对的脚本真实绝对路径
	Created  time.Time `json:"created"`  // 绑定创建时间
}

func validScriptPath(p string) bool {
	return path.IsAbs(p) && path.Clean(p) == p && strings.HasSuffix(p, ".sh") && !strings.ContainsAny(p, "\x00\r\n") && len(p) <= 1024
}
func (a *App) scriptRequest(w http.ResponseWriter, r *http.Request, write bool) (Server, RemoteScript, bool) {
	if _, ok := a.require(w, r, ""); !ok {
		return Server{}, RemoteScript{}, false
	}
	s, e := a.store.server(r.PathValue("id"))
	if e != nil {
		fail(w, 404, e.Error())
		return s, RemoteScript{}, false
	}
	if write && s.ReadOnly {
		fail(w, 403, "服务器处于只读模式")
		return s, RemoteScript{}, false
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	for _, b := range a.store.state.Scripts {
		if b.ServerID == s.ID && b.ID == r.PathValue("script") {
			return s, b, true
		}
	}
	fail(w, 404, "脚本绑定不存在")
	return s, RemoteScript{}, false
}
func (a *App) listScriptsHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	result := []RemoteScript{}
	for _, b := range a.store.state.Scripts {
		if b.ServerID == r.PathValue("id") {
			result = append(result, b)
		}
	}
	writeJSON(w, 200, result)
}
func (a *App) scriptRemote(ctx context.Context, s Server, p map[string]any) (json.RawMessage, error) {
	c, _, e := a.connect(ctx, s)
	if e != nil {
		return nil, errors.New("SSH 连接失败")
	}
	defer c.Close()
	out, e := transport.Run(ctx, c, remoteCommand("scripts.py"), payload(p), nil)
	if e != nil {
		var result struct{ Message string }
		if json.Unmarshal([]byte(strings.TrimSpace(out)), &result) == nil && result.Message != "" {
			return nil, errors.New(result.Message)
		}
		return nil, errors.New("远程脚本操作失败，请检查权限或稍后重试")
	}
	if !json.Valid([]byte(out)) {
		return nil, errors.New("远端返回无效数据")
	}
	return json.RawMessage(out), nil
}
func (a *App) bindScriptHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	s, e := a.store.server(r.PathValue("id"))
	if e != nil {
		fail(w, 404, e.Error())
		return
	}
	var in struct {
		Name string `json:"name"`
		Path string `json:"path"`
	}
	if !decode(w, r, &in) {
		return
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" || len(in.Name) > 120 || !validScriptPath(in.Path) {
		fail(w, 400, "请填写名称和规范的 .sh 绝对路径")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	raw, e := a.scriptRemote(ctx, s, map[string]any{"action": "bind", "path": in.Path})
	if e != nil {
		fail(w, 400, e.Error())
		return
	}
	var resolved struct{ Path string }
	if json.Unmarshal(raw, &resolved) != nil || !validScriptPath(resolved.Path) {
		fail(w, 400, "脚本真实路径无效")
		return
	}
	b := RemoteScript{WorkspaceID: s.WorkspaceID, ID: newID(), ServerID: s.ID, Name: in.Name, Path: resolved.Path, Created: time.Now()}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	for _, old := range a.store.state.Scripts {
		if old.ServerID == s.ID && old.Path == b.Path {
			fail(w, 409, "该脚本已绑定")
			return
		}
	}
	a.store.state.Scripts = append(a.store.state.Scripts, b)
	if e = a.store.saveLocked(); e != nil {
		a.store.state.Scripts = a.store.state.Scripts[:len(a.store.state.Scripts)-1]
		fail(w, 500, "保存脚本绑定失败")
		return
	}
	writeJSON(w, 200, b)
}
func (a *App) unbindScriptHTTP(w http.ResponseWriter, r *http.Request) {
	_, b, ok := a.scriptRequest(w, r, false)
	if !ok {
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	old := a.store.state.Scripts
	next := []RemoteScript{}
	for _, v := range old {
		if v.ID != b.ID {
			next = append(next, v)
		}
	}
	a.store.state.Scripts = next
	if a.store.saveLocked() != nil {
		a.store.state.Scripts = old
		fail(w, 500, "解绑失败")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
func (a *App) readScriptHTTP(w http.ResponseWriter, r *http.Request) {
	s, b, ok := a.scriptRequest(w, r, false)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	raw, e := a.scriptRemote(ctx, s, map[string]any{"action": "read", "path": b.Path})
	if e != nil {
		fail(w, 400, e.Error())
		return
	}
	writeJSON(w, 200, raw)
}
func (a *App) saveScriptHTTP(w http.ResponseWriter, r *http.Request) {
	s, b, ok := a.scriptRequest(w, r, true)
	if !ok {
		return
	}
	var in struct {
		Content  string `json:"content"`
		Revision string `json:"revision"`
	}
	if !decode(w, r, &in) {
		return
	}
	if len(in.Content) > 65536 || !utf8.ValidString(in.Content) || strings.ContainsRune(in.Content, 0) || in.Revision == "" {
		fail(w, 400, "脚本内容无效或超过 64 KiB")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	raw, e := a.scriptRemote(ctx, s, map[string]any{"action": "save", "path": b.Path, "content": in.Content, "revision": in.Revision})
	if e != nil {
		fail(w, 409, e.Error())
		return
	}
	writeJSON(w, 200, raw)
}
func validateScriptArgs(args []string) bool {
	if len(args) > 100 {
		return false
	}
	size := 0
	for _, v := range args {
		size += len(v)
		if strings.ContainsRune(v, 0) || len(v) > 1024 {
			return false
		}
	}
	return size <= 8192
}
func (a *App) runScriptHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	s, b, ok := a.scriptRequest(w, r, true)
	if !ok {
		return
	}
	var in struct {
		Args      []string `json:"args"`
		Revision  string   `json:"revision"`
		Timeout   int      `json:"timeout"`
		Confirmed bool     `json:"confirmed"`
	}
	if !decode(w, r, &in) {
		return
	}
	if !in.Confirmed || in.Revision == "" || in.Revision == "missing" || !validateScriptArgs(in.Args) || in.Timeout < 30 || in.Timeout > 7200 {
		fail(w, 400, "请读取现有脚本、核对执行范围，并设置 30–7200 秒的超时")
		return
	}
	p := map[string]any{"action": "run", "path": b.Path, "args": in.Args, "revision": in.Revision, "timeout": in.Timeout}
	a.startRemoteTask(w, s, u, "script", b.Path, b.Name, "scripts.py", p, time.Duration(in.Timeout+60)*time.Second)
}

var composeServiceName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`)

func (a *App) composeReleaseHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	s, e := a.store.server(r.PathValue("id"))
	if e != nil {
		fail(w, 404, e.Error())
		return
	}
	if s.ReadOnly {
		fail(w, 403, "服务器处于只读模式")
		return
	}
	var in struct {
		ScheduledFor *time.Time `json:"scheduledFor"`
		File         string     `json:"file"`
		Project      string     `json:"project"`
		Services     []string   `json:"services"`
		Parallel     int        `json:"parallel"`
		Confirmed    bool       `json:"confirmed"`
	}
	if !decode(w, r, &in) {
		return
	}
	if err := validateReleaseTime(in.ScheduledFor); err != nil {
		fail(w, 400, err.Error())
		return
	}
	if !in.Confirmed || !path.IsAbs(in.File) || path.Clean(in.File) != in.File || strings.ContainsAny(in.File, "\x00\r\n") || len(in.File) > 1024 || !composeServiceName.MatchString(in.Project) || len(in.Services) < 1 || len(in.Services) > 50 || in.Parallel < 1 || in.Parallel > 8 {
		fail(w, 400, "请指定 Compose 绝对路径、项目名、服务和 1–8 的并行数，并确认范围")
		return
	}
	seen := map[string]bool{}
	for _, name := range in.Services {
		if !composeServiceName.MatchString(name) || seen[name] {
			fail(w, 400, "服务名称无效或重复")
			return
		}
		seen[name] = true
	}
	a.startRemoteTask(w, s, u, "compose", in.File, "批量发布："+strings.Join(in.Services, "、"), "compose_release.py", map[string]any{"file": in.File, "project": in.Project, "services": in.Services, "parallel": in.Parallel, "backupDir": s.BackupDir}, 2*time.Hour, in.ScheduledFor)
}
func (a *App) startRemoteTask(w http.ResponseWriter, s Server, u User, kind, target, name, script string, p map[string]any, timeout time.Duration, scheduled ...*time.Time) {
	t := Task{ID: newID(), WorkspaceID: s.WorkspaceID, ServerID: s.ID, ServerName: s.Name, Kind: kind, Target: target, TargetName: name, Status: "queued", Actor: u.Username, ActorID: u.ID, Created: time.Now(), Events: []Event{{At: time.Now(), Message: "已确认操作范围，等待远程执行"}}}
	if kind == "compose" && len(scheduled) > 0 {
		planRelease(&t, scheduled[0], s, nil, nil, p)
	}
	if e := a.reserve(t, ""); e != nil {
		fail(w, 409, e.Error())
		return
	}
	if kind == "cleanup" {
		// 已预留服务器互斥后获取最新备份集合，避免预览后新增备份失去保护。
		p["entries"] = a.cleanupBackups(s.ID)
	}
	if t.Status != "scheduled" {
		go a.runRemoteTask(s, t, u, script, p, timeout)
	}
	writeJSON(w, 202, t)
}
func (a *App) runRemoteTask(s Server, t Task, u User, script string, p map[string]any, timeout time.Duration) {
	kind := t.Kind
	// 执行参数使用副本，避免修改持久化计划里的映射。
	parameters := make(map[string]any, len(p)+1)
	for key, value := range p {
		parameters[key] = value
	}
	p = parameters
	p["taskId"] = t.ID
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	if _, err := os.Stat(filepath.Join(a.store.dir, "maintenance.lock")); err == nil {
		a.finish(t.ID, "failed", "工具正在升级维护，未执行远程操作")
		return
	}
	if err := a.updateTask(t.ID, func(x *Task) { x.Status = "running" }); err != nil {
		a.taskUpdateFailed(t.ID, err)
		return
	}
	// 排队结束后再次核对服务器配置，避免使用已撤销的写入权限。
	current, e := a.store.server(s.ID)
	if e != nil || current.ReadOnly || current.Secret != s.Secret || current.Fingerprint != s.Fingerprint || current.Host != s.Host || current.Port != s.Port || current.Username != s.Username {
		a.finish(t.ID, "failed", "服务器配置已改变，未执行")
		return
	}
	c, creds, e := a.connect(ctx, s)
	if e != nil {
		a.finish(t.ID, "failed", "SSH 连接失败，未执行")
		return
	}
	defer c.Close()
	if kind == "container" || kind == "cleanup" || kind == "compose" || kind == "env_install" {
		latest, err := a.store.server(s.ID)
		if err != nil || latest.ReadOnly || !reflect.DeepEqual(latest, s) {
			a.finish(t.ID, "failed", "服务器配置已变化，未执行远程操作，请重新确认")
			return
		}
		// 连接建立后再次核对发起账号，避免已删除或降权的账号继续执行容器或环境安装操作。
		permission := "container.control"
		if kind == "compose" || script == "repair_build.py" {
			permission = "container.release"
		}
		if kind == "cleanup" {
			permission = "container.cleanup"
		}
		if kind == "env_install" {
			permission = "server.env.install"
		}
		authorized := a.userCanServer(context.Background(), u.ID, permission, s.ID)
		if !authorized {
			a.finish(t.ID, "failed", "发起账号已删除或已失去操作权限，未执行远程操作")
			return
		}
	}
	writer := &eventWriter{a: a, id: t.ID, secrets: []string{creds.Password, creds.PrivateKey, creds.Passphrase}}
	_, e = transport.Run(ctx, c, remoteCommand(script), payload(p), writer)
	writer.flush()
	writer.mu.Lock()
	result := writer.result
	writer.mu.Unlock()
	status := remoteTaskStatus(kind, result, e)
	if e != nil {
		a.finish(t.ID, status, "远程任务失败或连接中断；请核对服务器状态，未自动重试")
		return
	}
	if kind == "container" || kind == "compose" || kind == "cleanup" || kind == "env_install" {
		a.finish(t.ID, status, "")
		return
	}
	a.finish(t.ID, "succeeded", "远程进程正常结束，详细结果见执行日志")
}

// remoteTaskStatus 要求容器、批量发布、资源清理及环境安装返回明确结果，结果缺失时保留待核对状态。
func remoteTaskStatus(kind, result string, err error) string {
	if kind == "container" || kind == "compose" || kind == "cleanup" || kind == "env_install" {
		if err != nil {
			return "interrupted"
		}
		switch result {
		case "succeeded", "failed", "interrupted":
			return result
		case "rolled_back":
			if kind == "compose" {
				return result
			}
		}
		return "interrupted"
	}
	if err != nil {
		var exitError *ssh.ExitError
		if errors.As(err, &exitError) {
			return "failed"
		}
		return "interrupted"
	}
	return "succeeded"
}

// resolveRemoteTaskHTTP 只结束本地待核对记录，不对远端发送命令。
func (a *App) resolveRemoteTaskHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	var in struct {
		Confirmed bool `json:"confirmed"`
	}
	if !decode(w, r, &in) {
		return
	}
	if !in.Confirmed {
		fail(w, 400, "请先人工确认远程进程和容器状态")
		return
	}
	t, e := a.task(r.PathValue("id"))
	if e != nil {
		fail(w, 404, e.Error())
		return
	}
	if (t.Kind != "script" && t.Kind != "compose" && t.Kind != "container" && t.Kind != "cleanup" && t.Kind != "env_install") || t.Status != "interrupted" {
		fail(w, 409, "只有待核对的脚本、批量任务、容器操作、资源清理或环境安装可以结束记录")
		return
	}
	changed := false
	if e = a.updateTask(t.ID, func(x *Task) {
		if x.Status != "interrupted" {
			return
		}
		changed = true
		now := time.Now()
		x.Status = "failed"
		x.Finished = &now
		x.Events = append(x.Events, Event{At: now, Message: u.Username + " 已确认人工核对远端状态，结束本地记录；工具未执行远程终止或恢复"})
	}); e != nil {
		fail(w, 500, "保存核对结果失败")
		return
	}
	if !changed {
		fail(w, 409, "任务状态已改变")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}
