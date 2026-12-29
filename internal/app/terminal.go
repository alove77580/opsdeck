// 作者：Lethe；创建日期：2026-10-15。
package app

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"golang.org/x/crypto/ssh"
)

// terminalOrigin 拒绝没有浏览器来源或跨站发起的终端握手。
func terminalOrigin(r *http.Request) bool {
	u, err := url.Parse(r.Header.Get("Origin"))
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host == r.Host && u.User == nil
}

type terminalWriter struct {
	mu sync.Mutex
	ws *websocket.Conn
}

func (w *terminalWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	_ = w.ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
	if err := w.ws.WriteMessage(websocket.BinaryMessage, p); err != nil {
		return 0, err
	}
	return len(p), nil
}

// terminalAccess 同时供握手和权限预检使用，预检不连接目标 SSH 服务器。
func (a *App) terminalAccess(w http.ResponseWriter, r *http.Request) (User, Server, bool) {
	u, ok := a.require(w, r, "")
	if !ok {
		return u, Server{}, false
	}
	s, err := a.store.server(r.PathValue("id"))
	if err != nil {
		fail(w, 404, err.Error())
		return u, s, false
	}
	if s.ReadOnly {
		fail(w, 403, "只读服务器不能开启交互终端")
		return u, s, false
	}
	if a.localToken != "" && strings.TrimSpace(s.Secret) == "" {
		writeConnectError(w, 400, LocalCredentialsRequiredError{ServerID: s.ID})
		return u, s, false
	}
	if s.Fingerprint == "" || s.Secret == "" {
		fail(w, 400, "请先保存 SSH 凭据并核对服务器主机指纹")
		return u, s, false
	}
	return u, s, true
}
func (a *App) terminalCheckHTTP(w http.ResponseWriter, r *http.Request) {
	u, _, ok := a.terminalAccess(w, r)
	if !ok {
		return
	}
	a.mu.Lock()
	limited := a.terminalCounts[u.ID] >= 3
	a.mu.Unlock()
	if limited {
		fail(w, 429, "最多同时打开三个终端")
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// terminalSSHError 只返回可操作的错误分类，不向浏览器传递认证资料。
func terminalSSHError(err error) string {
	text := err.Error()
	switch {
	case strings.Contains(text, "指纹"):
		return "SSH 主机指纹校验失败，请重新检测并核对服务器身份后保存"
	case strings.Contains(text, "私钥"):
		return "SSH 私钥或私钥口令无效，请检查已保存的认证配置"
	case strings.Contains(text, "unable to authenticate"), strings.Contains(text, "no supported methods remain"):
		return "SSH 认证失败，请检查已保存的用户名、密码或私钥"
	}
	var dns *net.DNSError
	if errors.As(err, &dns) {
		return "SSH 地址解析失败，请检查服务器域名"
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return "SSH 连接或握手超时，请检查服务器地址、端口和网络连通性"
	}
	var op *net.OpError
	if errors.As(err, &op) {
		return "无法连接 SSH 端口，请检查服务器地址、端口和防火墙"
	}
	return "SSH 握手失败，请检查服务器 SSH 服务和认证配置"
}
func (w *terminalWriter) message(kind, message string) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	_ = w.ws.SetWriteDeadline(time.Now().Add(10 * time.Second))
	err := w.ws.WriteJSON(map[string]string{"type": kind, "message": message})
	if err == nil && kind == "error" {
		// 发送正常的关闭帧，避免浏览器用通道异常事件覆盖具体 SSH 错误。
		_ = w.ws.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseInternalServerErr, "SSH setup failed"), time.Now().Add(5*time.Second))
	}
	return err
}
func (a *App) terminalHTTP(w http.ResponseWriter, r *http.Request) {
	u, s, ok := a.terminalAccess(w, r)
	if !ok {
		return
	}
	if !terminalOrigin(r) {
		fail(w, 403, "终端来源校验失败，请检查代理是否保留访问域名和端口")
		return
	}
	// 在连接 SSH 之前检查升级头，避免把代理故障误报成 SSH 故障。
	if !websocket.IsWebSocketUpgrade(r) {
		fail(w, 426, "终端请求没有 WebSocket 升级头，请检查代理的 WebSocket 转发配置")
		return
	}
	a.mu.Lock()
	if a.terminalCounts == nil {
		a.terminalCounts = map[string]int{}
	}
	if a.terminalCounts[u.ID] >= 3 {
		a.mu.Unlock()
		fail(w, 429, "最多同时打开三个终端")
		return
	}
	a.terminalCounts[u.ID]++
	a.mu.Unlock()
	defer func() { a.mu.Lock(); a.terminalCounts[u.ID]--; a.mu.Unlock() }()
	upgrader := websocket.Upgrader{HandshakeTimeout: 10 * time.Second, CheckOrigin: terminalOrigin}
	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()
	ws.SetReadLimit(64 << 10)
	out := &terminalWriter{ws: ws}
	// 先建立浏览器通道，再执行 SSH 握手，使浏览器能够看到具体失败原因。
	ctx, cancel := context.WithTimeout(r.Context(), time.Hour)
	defer cancel()
	c, _, err := a.connect(ctx, s)
	if err != nil {
		_ = out.message("error", terminalSSHError(err))
		return
	}
	defer c.Close()
	fileID := newID()
	files := &terminalFileSession{userID: u.ID, server: s, client: c, ctx: ctx, operations: make(chan struct{}, 1)}
	a.mu.Lock()
	if a.fileSessions == nil {
		a.fileSessions = map[string]*terminalFileSession{}
	}
	a.fileSessions[fileID] = files
	a.mu.Unlock()
	defer func() { a.mu.Lock(); delete(a.fileSessions, fileID); a.mu.Unlock() }()
	sh, err := c.NewSession()
	if err != nil {
		_ = out.message("error", "SSH 已连接，但服务器拒绝创建会话，请检查会话数量限制")
		return
	}
	defer sh.Close()
	input, err := sh.StdinPipe()
	if err != nil {
		_ = out.message("error", "SSH 会话无法打开终端输入")
		return
	}
	if err = sh.RequestPty("xterm-256color", 30, 120, ssh.TerminalModes{ssh.ECHO: 1, ssh.TTY_OP_ISPEED: 14400, ssh.TTY_OP_OSPEED: 14400}); err != nil {
		_ = out.message("error", "SSH 已连接，但服务器拒绝交互终端，请检查 PermitTTY 和账号限制")
		return
	}
	// 在同一个进程中启动登录 Shell，进程编号只在随机标识帧中发送一次，不写临时文件。
	marker := "\x1b]777;autoship-" + fileID + ";"
	tracker := &terminalPIDWriter{out: out, marker: []byte(marker), pid: &files.pid}
	sh.Stdout = tracker
	sh.Stderr = tracker
	startup := "printf '\\033]777;autoship-" + fileID + ";%s\\007' \"$$\"; exec \"${SHELL:-/bin/sh}\" -l"
	if err = sh.Start(startup); err != nil {
		_ = out.message("error", "SSH 已连接，但无法启动 Shell，请检查账号的登录 Shell 和访问限制")
		return
	}
	if out.message("session", fileID) != nil {
		return
	}
	if out.message("ready", "") != nil {
		return
	}
	go pollTerminalDirectory(files, out)
	done := make(chan struct{})
	defer close(done)
	go func() { _ = sh.Wait(); _ = ws.Close() }()
	// 定时校验登录状态、账号权限和服务器配置；凭据或只读设置改变后关闭旧连接。
	go func() {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ctx.Done():
				_ = ws.Close()
				return
			case <-ticker.C:
				current, e := a.store.server(s.ID)
				actor, valid := a.user(r)
				// 撤权后关闭交互连接：账号停用、失去终端能力或服务器授权时立即断开。
				roleOK := a.stillAuthorized(context.Background(), u.ID, "terminal.connect", s.ID)
				if e != nil || current.ReadOnly || current.Secret != s.Secret || current.Host != s.Host || current.Port != s.Port || current.Username != s.Username || current.Fingerprint != s.Fingerprint || !valid || actor.ID != u.ID || !roleOK {
					_ = ws.Close()
					return
				}
				if ws.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
					_ = ws.Close()
					return
				}
			}
		}
	}()
	_ = ws.SetReadDeadline(time.Now().Add(45 * time.Second))
	ws.SetPongHandler(func(string) error { return ws.SetReadDeadline(time.Now().Add(45 * time.Second)) })
	for {
		_, raw, e := ws.ReadMessage()
		if e != nil {
			return
		}
		var msg struct {
			Type    string `json:"type"`
			Data    string `json:"data"`
			Cols    int    `json:"cols"`
			Rows    int    `json:"rows"`
			Enabled bool   `json:"enabled"`
		}
		if json.Unmarshal(raw, &msg) != nil {
			return
		}
		switch msg.Type {
		case "files":
			files.follow.Store(msg.Enabled)
		case "input":
			if _, e = io.WriteString(input, msg.Data); e != nil {
				return
			}
		case "resize":
			if msg.Cols < 2 || msg.Cols > 500 || msg.Rows < 2 || msg.Rows > 200 {
				return
			}
			if sh.WindowChange(msg.Rows, msg.Cols) != nil {
				return
			}
		default:
			return
		}
	}
}
