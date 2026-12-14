// 作者：Lethe；创建日期：2026-10-15。
package app

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"autoship/internal/transport"
	"golang.org/x/crypto/ssh"
)

type terminalFileSession struct {
	userID     string          // 当前终端所属的登录账号
	server     Server          // 建立连接时核对过的服务器资料
	client     *ssh.Client     // 与交互终端共用同一条 SSH 连接
	ctx        context.Context // 终端关闭时同步取消文件请求
	pid        atomic.Int64    // 远端交互 Shell 的进程编号
	follow     atomic.Bool     // 仅文件面板打开时查询工作目录
	operations chan struct{}   // 每个终端串行执行文件操作
}

// terminalPIDWriter 只截取启动时带随机标识的进程编号，不解析提示符或用户命令。
type terminalPIDWriter struct {
	mu       sync.Mutex
	out      io.Writer
	marker   []byte
	pending  []byte
	finished bool
	pid      *atomic.Int64
}

func (w *terminalPIDWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.finished {
		return w.out.Write(p)
	}
	w.pending = append(w.pending, p...)
	start := bytes.Index(w.pending, w.marker)
	if start < 0 {
		// 保留可能横跨两个输出块的标识前缀，其他输出立即转发。
		n := len(w.pending) - len(w.marker) + 1
		if n > 0 {
			if _, err := w.out.Write(w.pending[:n]); err != nil {
				return 0, err
			}
			w.pending = w.pending[n:]
		}
		return len(p), nil
	}
	end := bytes.IndexByte(w.pending[start+len(w.marker):], '\a')
	if end < 0 {
		if len(w.pending)-start > len(w.marker)+24 {
			return 0, errors.New("终端进程标识无效")
		}
		return len(p), nil
	}
	end += start + len(w.marker)
	pid, err := strconv.ParseInt(string(w.pending[start+len(w.marker):end]), 10, 32)
	if err != nil || pid <= 0 {
		return 0, errors.New("终端进程编号无效")
	}
	w.pid.Store(pid)
	w.finished = true
	visible := append(append([]byte{}, w.pending[:start]...), w.pending[end+1:]...)
	w.pending = nil
	if len(visible) > 0 {
		if _, err = w.out.Write(visible); err != nil {
			return 0, err
		}
	}
	return len(p), nil
}

func sameFileServer(a, b Server) bool {
	return !a.ReadOnly && a.ID == b.ID && a.Host == b.Host && a.Port == b.Port && a.Username == b.Username && a.Secret == b.Secret && a.Fingerprint == b.Fingerprint
}

func (a *App) fileAccess(w http.ResponseWriter, r *http.Request, id string) (*terminalFileSession, bool) {
	u, server, ok := a.terminalAccess(w, r)
	if !ok {
		return nil, false
	}
	a.mu.Lock()
	s := a.fileSessions[id]
	a.mu.Unlock()
	if s == nil || s.userID != u.ID || !sameFileServer(server, s.server) || s.ctx.Err() != nil {
		fail(w, 403, "文件管理连接已失效，请重新连接对应服务器的 SSH")
		return nil, false
	}
	// 不依赖浏览器按钮状态，账号被移除或降为只读后立即拒绝文件请求。
	allowed := a.stillAuthorized(r.Context(), u.ID, "terminal.files.view", server.ID)
	if !allowed {
		fail(w, 403, "当前账号没有文件管理权限")
		return nil, false
	}
	return s, true
}

func fileRemote(ctx context.Context, s *terminalFileSession, params map[string]any) (json.RawMessage, error) {
	select {
	case s.operations <- struct{}{}:
		defer func() { <-s.operations }()
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-s.ctx.Done():
		return nil, errors.New("SSH 连接已结束")
	}
	if s.ctx.Err() != nil {
		return nil, errors.New("SSH 连接已结束")
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	output, err := transport.Run(ctx, s.client, remoteCommand("files.py"), payload(params), nil)
	var failure struct {
		Error string `json:"error"`
	}
	decodeError := json.Unmarshal([]byte(strings.TrimSpace(output)), &failure)
	if failure.Error != "" {
		return nil, errors.New(failure.Error)
	}
	if err != nil {
		return nil, errors.New("文件操作中断，结果未确认；请刷新目录核对后再操作")
	}
	if decodeError != nil {
		return nil, errors.New("远端未返回有效文件数据，请确认服务器支持 Python 3")
	}
	return json.RawMessage(strings.TrimSpace(output)), nil
}

func (a *App) listFilesHTTP(w http.ResponseWriter, r *http.Request) {
	s, ok := a.fileAccess(w, r, r.URL.Query().Get("session"))
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	result, err := fileRemote(ctx, s, map[string]any{"action": "list", "path": r.URL.Query().Get("path")})
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, result)
}

func (a *App) manageFilesHTTP(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Session     string `json:"session"`     // 所属交互终端的临时编号
		Action      string `json:"action"`      // 明确选择的文件操作
		Source      string `json:"source"`      // 源文件或目录绝对路径
		Destination string `json:"destination"` // 目标绝对路径，不覆盖现有文件
		Mode        string `json:"mode"`        // 文件权限的八进制文本
		Content     string `json:"content"`     // UTF-8 文本内容或上传文件的 Base64 内容
		Revision    string `json:"revision"`    // 读取时的文件版本，防止覆盖外部修改
		UploadID    string `json:"uploadId"`    // 分块上传的随机临时编号
		Overwrite   bool   `json:"overwrite"`   // 用户确认后允许覆盖同名普通文件
		Offset      int64  `json:"offset"`      // 当前分块的起始字节位置
		Size        int64  `json:"size"`        // 上传文件的完整字节数
	}
	// 普通操作与分块请求共用入口；4 MiB 分块的 Base64 编码包含在 16 MiB 上限内。
	r.Body = http.MaxBytesReader(w, r.Body, 16<<20)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		fail(w, 400, "文件请求无效或超过 16 MiB 限制")
		return
	}
	if decoder.Decode(&struct{}{}) != io.EOF {
		fail(w, 400, "请求只能包含一个 JSON 对象")
		return
	}
	s, ok := a.fileAccess(w, r, input.Session)
	if !ok {
		return
	}
	switch input.Action {
	case "copy", "move", "rename", "delete", "chmod", "mkdir", "read", "write", "create", "upload", "upload-start", "upload-chunk", "upload-finish", "upload-abort":
	default:
		fail(w, 400, "不支持的文件操作")
		return
	}
	// 读取以外的文件操作均会修改远端，需要文件写入能力。
	if input.Action != "read" && !a.stillAuthorized(r.Context(), s.userID, "terminal.files.write", r.PathValue("id")) {
		fail(w, 403, "当前账号没有文件写入权限")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
	defer cancel()
	itemPath := input.Source
	if input.Action == "mkdir" || input.Action == "create" || strings.HasPrefix(input.Action, "upload") {
		itemPath = input.Destination
	}
	result, err := fileRemote(ctx, s, map[string]any{"action": input.Action, "path": itemPath, "source": input.Source, "destination": input.Destination, "mode": input.Mode, "content": input.Content, "revision": input.Revision, "uploadId": input.UploadID, "overwrite": input.Overwrite, "offset": input.Offset, "size": input.Size})
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, result)
}

func pollTerminalDirectory(s *terminalFileSession, out *terminalWriter) {
	ticker := time.NewTicker(1500 * time.Millisecond)
	defer ticker.Stop()
	lastPath, lastError := "", ""
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
			if !s.follow.Load() || s.pid.Load() == 0 {
				continue
			}
			// 目录查询不排队到长时间复制后面，保持终端目录同步独立。
			ctx, cancel := context.WithTimeout(s.ctx, 5*time.Second)
			output, err := transport.Run(ctx, s.client, remoteCommand("files.py"), payload(map[string]any{"action": "cwd", "pid": s.pid.Load()}), nil)
			cancel()
			var result struct {
				Path  string `json:"path"`
				Error string `json:"error"`
			}
			if err == nil {
				err = json.Unmarshal([]byte(strings.TrimSpace(output)), &result)
			}
			if err != nil || result.Path == "" {
				notice := "暂时无法读取终端工作目录，可以手动输入路径浏览"
				if notice != lastError {
					_ = out.message("cwd-error", notice)
					lastError = notice
				}
				continue
			}
			if result.Path != lastPath || lastError != "" {
				_ = out.message("cwd", result.Path)
				lastPath = result.Path
				lastError = ""
			}
		}
	}
}
