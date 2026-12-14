// 作者：Lethe；创建日期：2026-12-14。
// 本机直连加速模式专用接口：同步远程服务器脱敏元信息，并在本机独立加密保存 SSH 凭据（永不上传远程）。
package app

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
)

const localCredentialsRequiredCode = "LOCAL_CREDENTIALS_REQUIRED"

// LocalCredentialsRequiredError 表示本机直连加速引擎尚未保存目标服务器的本机 SSH 凭据。
type LocalCredentialsRequiredError struct {
	ServerID string
}

func (e LocalCredentialsRequiredError) Error() string {
	return "本机直连加速需先在本机保存一次该服务器的 SSH 凭据（仅存本机，不上传云端）"
}

// writeLocalCredentialsErrorIfNeeded 仅当错误为本机凭据缺失时写出 HTTP 428 并返回 true；其他错误返回 false 交由调用方按原逻辑处理。
func writeLocalCredentialsErrorIfNeeded(w http.ResponseWriter, err error) bool {
	if err == nil {
		return false
	}
	var credErr LocalCredentialsRequiredError
	if errors.As(err, &credErr) {
		writeJSON(w, http.StatusPreconditionRequired, map[string]string{
			"error":    credErr.Error(),
			"code":     localCredentialsRequiredCode,
			"serverId": credErr.ServerID,
		})
		return true
	}
	return false
}

// writeConnectError 若错误为本机凭据缺失，则返回 HTTP 428 与结构化错误码，供桌面端自动弹出本机凭据录入框；否则按 fallbackStatus 返回常规错误。
func writeConnectError(w http.ResponseWriter, fallbackStatus int, err error) bool {
	if err == nil {
		return false
	}
	if writeLocalCredentialsErrorIfNeeded(w, err) {
		return true
	}
	fail(w, fallbackStatus, err.Error())
	return true
}

// requireLocalMode 强制校验当前进程处于本机 Sidecar 模式且请求携带有效的 X-AutoShip-Local-Token。
// 非本机模式下（远程服务器）一律返回 403，禁止任何远程调用。
func (a *App) requireLocalMode(w http.ResponseWriter, r *http.Request) bool {
	if a.localToken == "" || !a.hasValidLocalToken(r) {
		fail(w, http.StatusForbidden, "该接口仅在本机直连加速模式下开放")
		return false
	}
	return true
}

type localSyncServerItem struct {
	ID               string              `json:"id"`
	Name             string              `json:"name"`
	Host             string              `json:"host"`
	Port             int                 `json:"port"`
	Username         string              `json:"username"`
	Fingerprint      string              `json:"fingerprint"`
	BackupDir        string              `json:"backupDir"`
	JarDir           string              `json:"jarDir"`
	JarDirs          []string            `json:"jarDirs"`
	AllowedSiteRoots []string            `json:"allowedSiteRoots"`
	ManualSites      []ManualSiteBinding `json:"manualSites"`
	Production       bool                `json:"production"`
	ReadOnly         bool                `json:"readOnly"`
	JarConcurrency   int                 `json:"jarConcurrency"`
}

func (a *App) syncLocalServersHTTP(w http.ResponseWriter, r *http.Request) {
	if !a.requireLocalMode(w, r) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 2<<20)
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		fail(w, http.StatusBadRequest, "请求正文读取失败")
		return
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		fail(w, http.StatusBadRequest, "请求参数无效")
		return
	}
	var items []localSyncServerItem
	if trimmed[0] == '[' {
		if err := json.Unmarshal(trimmed, &items); err != nil {
			fail(w, http.StatusBadRequest, "服务器元信息列表格式无效")
			return
		}
	} else {
		var wrapper struct {
			Servers []localSyncServerItem `json:"servers"`
		}
		if err := json.Unmarshal(trimmed, &wrapper); err != nil {
			fail(w, http.StatusBadRequest, "服务器元信息格式无效")
			return
		}
		items = wrapper.Servers
	}

	a.store.mu.Lock()
	defer a.store.mu.Unlock()

	existingIdx := make(map[string]int, len(a.store.state.Servers))
	for i, s := range a.store.state.Servers {
		existingIdx[s.ID] = i
	}
	synced := 0
	for _, item := range items {
		id := strings.TrimSpace(item.ID)
		if id == "" {
			continue
		}
		port := item.Port
		if port <= 0 || port > 65535 {
			port = 22
		}
		jarDirs := append([]string(nil), item.JarDirs...)
		if len(jarDirs) == 0 && strings.TrimSpace(item.JarDir) != "" {
			jarDirs = []string{strings.TrimSpace(item.JarDir)}
		}
		allowedRoots := append([]string(nil), item.AllowedSiteRoots...)
		manualSites := append([]ManualSiteBinding(nil), item.ManualSites...)

		if idx, ok := existingIdx[id]; ok {
			// 完整保留本机已加密保存的 Secret 与 HasCredentials，绝不覆盖。
			cur := a.store.state.Servers[idx]
			cur.Name = strings.TrimSpace(item.Name)
			cur.Host = strings.TrimSpace(item.Host)
			cur.Port = port
			cur.Username = strings.TrimSpace(item.Username)
			cur.Fingerprint = strings.TrimSpace(item.Fingerprint)
			cur.BackupDir = strings.TrimSpace(item.BackupDir)
			cur.JarDir = strings.TrimSpace(item.JarDir)
			cur.JarDirs = jarDirs
			cur.AllowedSiteRoots = allowedRoots
			cur.ManualSites = manualSites
			cur.Production = item.Production
			cur.ReadOnly = item.ReadOnly
			cur.JarConcurrency = item.JarConcurrency
			cur.HasCredentials = strings.TrimSpace(cur.Secret) != ""
			a.store.state.Servers[idx] = cur
		} else {
			a.store.state.Servers = append(a.store.state.Servers, Server{
				ID:               id,
				Name:             strings.TrimSpace(item.Name),
				Host:             strings.TrimSpace(item.Host),
				Port:             port,
				Username:         strings.TrimSpace(item.Username),
				Fingerprint:      strings.TrimSpace(item.Fingerprint),
				BackupDir:        strings.TrimSpace(item.BackupDir),
				JarDir:           strings.TrimSpace(item.JarDir),
				JarDirs:          jarDirs,
				AllowedSiteRoots: allowedRoots,
				ManualSites:      manualSites,
				Production:       item.Production,
				ReadOnly:         item.ReadOnly,
				JarConcurrency:   item.JarConcurrency,
				Secret:           "",
				HasCredentials:   false,
			})
			existingIdx[id] = len(a.store.state.Servers) - 1
		}
		synced++
	}
	if err := a.store.saveLocked(); err != nil {
		fail(w, http.StatusInternalServerError, "本机服务器元信息保存失败")
		return
	}
	creds := make(map[string]bool, len(a.store.state.Servers))
	for _, s := range a.store.state.Servers {
		creds[s.ID] = strings.TrimSpace(s.Secret) != ""
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"synced":      synced,
		"credentials": creds,
	})
}

func (a *App) saveLocalCredentialsHTTP(w http.ResponseWriter, r *http.Request) {
	if !a.requireLocalMode(w, r) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if id == "" {
		fail(w, http.StatusBadRequest, "服务器编号不能为空")
		return
	}
	var in struct {
		Password   string `json:"password"`
		PrivateKey string `json:"privateKey"`
		Passphrase string `json:"passphrase"`
		Clear      bool   `json:"clear"`
	}
	if !decodeLimit(w, r, &in, 256<<10) {
		return
	}

	a.store.mu.Lock()
	defer a.store.mu.Unlock()

	idx := -1
	for i, s := range a.store.state.Servers {
		if s.ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		fail(w, http.StatusNotFound, "本机尚未同步该服务器元信息，请先刷新服务器列表")
		return
	}
	if in.Clear {
		a.store.state.Servers[idx].Secret = ""
		a.store.state.Servers[idx].HasCredentials = false
	} else {
		if in.Password == "" && strings.TrimSpace(in.PrivateKey) == "" {
			fail(w, http.StatusBadRequest, "请填写 SSH 密码或私钥")
			return
		}
		secret, err := a.store.encrypt(Credentials{
			Password:   in.Password,
			PrivateKey: in.PrivateKey,
			Passphrase: in.Passphrase,
		})
		if err != nil {
			fail(w, http.StatusInternalServerError, "本机凭据加密失败")
			return
		}
		a.store.state.Servers[idx].Secret = secret
		a.store.state.Servers[idx].HasCredentials = true
	}
	if err := a.store.saveLocked(); err != nil {
		fail(w, http.StatusInternalServerError, "本机凭据保存失败")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"serverId":       id,
		"hasCredentials": a.store.state.Servers[idx].HasCredentials,
	})
}

func (a *App) localCredentialsStatusHTTP(w http.ResponseWriter, r *http.Request) {
	if !a.requireLocalMode(w, r) {
		return
	}
	a.store.mu.RLock()
	creds := make(map[string]bool, len(a.store.state.Servers))
	for _, s := range a.store.state.Servers {
		creds[s.ID] = strings.TrimSpace(s.Secret) != ""
	}
	a.store.mu.RUnlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"credentials": creds,
	})
}
