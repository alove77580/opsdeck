// 作者：Lethe；创建日期：2026-10-12。
package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"autoship/internal/transport"
)

func pythonInline(code string) string { return "python3 -u -c " + quote(code) }

var rollbackIDPattern = regexp.MustCompile(`^[a-f0-9]{32}$`)

// rollbackBackupRoot 校验原任务目录归属，远端仍负责真实路径、软链接及清单核验。
func rollbackBackupRoot(directory, serverID, taskID string) (string, error) {
	if !path.IsAbs(directory) || path.Clean(directory) != directory || strings.ContainsAny(directory, "\x00\r\n\\") || !rollbackIDPattern.MatchString(serverID) || !rollbackIDPattern.MatchString(taskID) {
		return "", errors.New("备份路径无效")
	}
	parent := path.Dir(directory)
	root := path.Dir(parent)
	if path.Base(directory) != taskID || path.Base(parent) != serverID || root == "/" || root == "/tmp" || root == "/var/tmp" {
		return "", errors.New("备份路径归属或根目录无效")
	}
	for _, prefix := range []string{"/tmp/", "/var/tmp/", "/proc/", "/sys/", "/dev/"} {
		if strings.HasPrefix(root+"/", prefix) {
			return "", errors.New("备份根目录不安全")
		}
	}
	return root, nil
}
func (a *App) inspectTask(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	t, err := a.task(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	if t.BackupPath == "" || t.BackupDeletedAt != nil {
		fail(w, 400, "任务尚未建立备份或备份已清理")
		return
	}
	s, err := a.store.server(t.ServerID)
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	c, _, err := a.connect(ctx, s)
	if err != nil {
		fail(w, 400, "SSH 连接失败")
		return
	}
	defer c.Close()
	code := `import os,sys,json
from pathlib import Path
p=json.load(sys.stdin)
f=os.path.join(p['directory'],'rollback-result.json' if p['rollback'] else 'manifest.json')
if not os.path.isfile(f):
 print(json.dumps({'phase':'unknown','message':'未发现完成记录，请核对远端目标和暂存目录'}))
else:
 m=json.loads(Path(f).read_text())
 print(json.dumps({k:m.get(k,'') for k in ['phase','oldImage','newImage','stagePath','previousPath']}))`
	text, err := transport.Run(ctx, c, pythonInline(code), payload(map[string]any{"directory": t.BackupPath, "rollback": t.Kind == "rollback"}), nil)
	if err != nil {
		fail(w, 400, "无法读取远端任务记录")
		return
	}
	var result map[string]string
	if json.Unmarshal([]byte(text), &result) != nil {
		fail(w, 400, "远端任务记录无效")
		return
	}
	if t.Status == "interrupted" {
		phase := result["phase"]
		if phase == "succeeded" || phase == "failed" || phase == "rolled_back" {
			a.finish(t.ID, phase, "已通过只读检查同步远端完成记录")
		}
	}
	writeJSON(w, 200, result)
}
func (a *App) rollbackHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	original, err := a.task(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	if original.Kind == "rollback" || original.BackupPath == "" || original.BackupDeletedAt != nil || (original.Status != "succeeded" && original.Status != "partial" && original.Status != "interrupted") {
		fail(w, 400, "只有成功、部分成功或待核对的发布任务可以恢复旧版本")
		return
	}
	s, err := a.store.server(original.ServerID)
	if err != nil {
		fail(w, 404, err.Error())
		return
	}
	if s.ReadOnly {
		fail(w, 403, "服务器处于只读模式")
		return
	}
	root, err := rollbackBackupRoot(original.BackupPath, s.ID, original.ID)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	t := Task{ID: newID(), WorkspaceID: s.WorkspaceID, ServerID: s.ID, ServerName: s.Name, Kind: "rollback", Target: original.Target, TargetName: original.TargetName, OriginalTask: original.ID, Status: "queued", Actor: u.Username, ActorID: u.ID, Created: time.Now(), Events: []Event{{At: time.Now(), Message: "准备恢复指定发布之前的版本；远端会核对当前版本归属"}}}
	if err = a.reserve(t, original.ID); err != nil {
		fail(w, 409, err.Error())
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Hour)
		defer cancel()
		if e := a.updateTask(t.ID, func(x *Task) { x.Status = "running" }); e != nil {
			a.taskUpdateFailed(t.ID, e)
			return
		}
		c, creds, e := a.connect(ctx, s)
		if e != nil {
			a.finish(t.ID, "failed", "SSH 连接失败，未开始恢复")
			return
		}
		defer c.Close()
		// 回滚审计资料与原备份同级，避免服务器配置改变后找不到旧备份。
		prep := map[string]any{"backupDir": root, "serverId": s.ID, "taskId": t.ID, "sitePaths": []string{}, "required": int64(1 << 30)}
		text, e := transport.Run(ctx, c, remoteCommand("prepare.py"), payload(prep), nil)
		if e != nil {
			a.finish(t.ID, "failed", "无法创建回滚审计目录")
			return
		}
		dir := strings.TrimSpace(text)
		if e = a.updateTask(t.ID, func(x *Task) { x.BackupPath = dir }); e != nil {
			a.taskUpdateFailed(t.ID, e)
			return
		}
		writer := &eventWriter{a: a, id: t.ID, secrets: []string{creds.Password, creds.PrivateKey, creds.Passphrase}}
		_, e = transport.Run(ctx, c, remoteCommand("rollback.py"), payload(map[string]any{"originalDirectory": original.BackupPath, "directory": dir, "serverId": s.ID, "taskId": t.ID, "originalTask": original.ID}), writer)
		writer.flush()
		writer.mu.Lock()
		result := writer.result
		writer.mu.Unlock()
		if e != nil || result == "" {
			a.finish(t.ID, "interrupted", "恢复未确认完成，请检查任务记录和远端状态")
			return
		}
		if result == "failed" || result == "rolled_back" || result == "interrupted" {
			a.finish(t.ID, result, "")
			return
		}
		a.finish(t.ID, "succeeded", "")
		a.finish(original.ID, "restored", "已通过恢复任务 "+t.ID+" 恢复发布前的版本")
	}()
	writeJSON(w, 202, t)
}

func (a *App) logFiles(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	s, e := a.store.server(r.PathValue("id"))
	if e != nil {
		fail(w, 404, e.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	c, _, e := a.connect(ctx, s)
	if e != nil {
		if writeLocalCredentialsErrorIfNeeded(w, e) {
			return
		}
		fail(w, 400, "SSH 连接失败")
		return
	}
	defer c.Close()
	code := `import sys,json,os,subprocess
p=json.load(sys.stdin)
x=json.loads(subprocess.check_output(['docker','inspect',p['container']],text=True))[0]
files=[]
for m in x.get('Mounts',[]):
 if m.get('Type')=='bind' and m.get('Destination','').rstrip('/').endswith('/logs') and os.path.isdir(m['Source']):
  for base,dirs,names in os.walk(m['Source'],followlinks=False):
   dirs[:]=[d for d in dirs if not os.path.islink(os.path.join(base,d))]
   if len(files)>300: break
   for name in names:
    f=os.path.join(base,name)
    if not name.endswith('.gz') and not os.path.islink(f) and os.path.isfile(f): files.append(f)
print(json.dumps(sorted(files)[:300]))`
	text, e := transport.Run(ctx, c, pythonInline(code), payload(map[string]string{"container": r.URL.Query().Get("container")}), nil)
	if e != nil {
		fail(w, 400, "无法读取该容器的日志目录")
		return
	}
	var files []string
	if json.Unmarshal([]byte(text), &files) != nil {
		fail(w, 400, "日志列表无效")
		return
	}
	writeJSON(w, 200, files)
}

type sseWriter struct {
	mu      sync.Mutex
	w       http.ResponseWriter
	secrets []string
	buffer  string
}

func (s *sseWriter) Write(b []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.buffer += string(b)
	keep := 3
	for _, secret := range s.secrets {
		if len(secret)-1 > keep {
			keep = len(secret) - 1
		}
	}
	end := len(s.buffer) - keep
	if end <= 0 {
		return len(b), nil
	}
	// 保留可能跨数据块的凭据尾部，且不拆开中文字符。
	for changed := true; changed; {
		changed = false
		for _, secret := range s.secrets {
			if secret == "" {
				continue
			}
			for offset := 0; offset < end; {
				i := strings.Index(s.buffer[offset:], secret)
				if i < 0 {
					break
				}
				i += offset
				if i < end && i+len(secret) > end {
					end = i
					changed = true
					break
				}
				offset = i + len(secret)
			}
		}
	}
	for end > 0 && !utf8.RuneStart(s.buffer[end]) {
		end--
	}
	text := s.buffer[:end]
	s.buffer = s.buffer[end:]
	err := s.send(text)
	return len(b), err
}
func (s *sseWriter) send(text string) error {
	if text == "" {
		return nil
	}
	for _, secret := range s.secrets {
		if secret != "" {
			text = strings.ReplaceAll(text, secret, "[已隐藏]")
		}
	}
	raw, _ := json.Marshal(map[string]string{"text": text})
	_, err := fmt.Fprintf(s.w, "data: %s\n\n", raw)
	if f, ok := s.w.(http.Flusher); ok {
		f.Flush()
	}
	return err
}
func (s *sseWriter) flush() {
	s.mu.Lock()
	defer s.mu.Unlock()
	_ = s.send(s.buffer)
	s.buffer = ""
}
func (s *sseWriter) heartbeat() {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, _ = fmt.Fprint(s.w, ": heartbeat\n\n")
	if f, ok := s.w.(http.Flusher); ok {
		f.Flush()
	}
}
func (a *App) logs(w http.ResponseWriter, r *http.Request) {
	logUser, ok := a.require(w, r, "")
	if !ok {
		return
	}
	logServerID := r.PathValue("id")
	s, e := a.store.server(r.PathValue("id"))
	if e != nil {
		fail(w, 404, e.Error())
		return
	}
	once := r.URL.Query().Get("once") == "1"
	timeout := 15 * time.Minute
	if once {
		timeout = 30 * time.Second
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	c, creds, e := a.connect(ctx, s)
	if e != nil {
		if writeLocalCredentialsErrorIfNeeded(w, e) {
			return
		}
		fail(w, 400, "SSH 连接失败")
		return
	}
	defer c.Close()
	if once {
		// 一次性快照模式：供日志聚合排障插件按需拉取最近日志并脱敏返回。
		out, err := transport.Run(ctx, c, remoteCommand("logs.py"), payload(map[string]string{
			"container": r.URL.Query().Get("container"),
			"file":      r.URL.Query().Get("file"),
			"tail":      r.URL.Query().Get("tail"),
			"once":      "1",
		}), nil)
		if err != nil {
			fail(w, 400, "拉取容器日志失败，请检查容器状态")
			return
		}
		text := out
		for _, secret := range []string{creds.Password, creds.Passphrase, creds.PrivateKey} {
			if secret != "" {
				text = strings.ReplaceAll(text, secret, "[已隐藏]")
			}
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(text))
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	writer := &sseWriter{w: w, secrets: []string{creds.Password, creds.Passphrase, creds.PrivateKey}}
	writer.heartbeat()
	heartbeatDone := make(chan struct{})
	go func() {
		defer close(heartbeatDone)
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				// 撤权、账号停用或失去服务器授权后关闭日志流。
				if !a.stillAuthorized(context.Background(), logUser.ID, "container.view", logServerID) {
					cancel()
					return
				}
				writer.heartbeat()
			}
		}
	}()
	_, e = transport.Run(ctx, c, remoteCommand("logs.py"), payload(map[string]string{"container": r.URL.Query().Get("container"), "file": r.URL.Query().Get("file")}), writer)
	if e != nil && r.Context().Err() == nil {
		_, _ = writer.Write([]byte("\n日志连接结束，请重新连接或检查容器状态。\n"))
	}
	cancel()
	<-heartbeatDone
	writer.flush()
	writer.mu.Lock()
	_, _ = fmt.Fprint(w, "event: end\ndata: {}\n\n")
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
	writer.mu.Unlock()
}
