// 作者：Lethe；创建日期：2026-11-20。
package app

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"time"

	"autoship/internal/transport"
)

type cleanupSelection struct {
	Kind        string `json:"kind"`        // 资源类型：悬空镜像、闲置镜像、停止容器、网络、数据卷或构建缓存
	ID          string `json:"id"`          // Docker 资源完整编号或数据卷名称
	Fingerprint string `json:"fingerprint"` // 预览时资源身份及引用状态的摘要
}

// cleanupBackups 仅将本服务器登记且尚未删除的备份路径交给远端核对引用。
func (a *App) cleanupBackups(id string) []backupEntry {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	entries := []backupEntry{}
	for _, t := range a.store.state.Tasks {
		if t.ServerID == id && t.BackupPath != "" && t.BackupDeletedAt == nil {
			entries = append(entries, backupEntry{TaskID: t.ID, Path: t.BackupPath})
		}
	}
	return entries
}

func (a *App) dockerCleanupPreviewHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	s, err := a.store.server(r.PathValue("id"))
	if err != nil {
		fail(w, 404, "服务器不存在")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	c, _, err := a.connect(ctx, s)
	if err != nil {
		if writeLocalCredentialsErrorIfNeeded(w, err) {
			return
		}
		fail(w, 502, "无法连接服务器读取清理预览")
		return
	}
	defer c.Close()
	raw, err := transport.Run(ctx, c, remoteCommand("docker_cleanup.py"), payload(map[string]any{"action": "preview", "entries": a.cleanupBackups(s.ID)}), nil)
	var result map[string]any
	if err != nil || json.Unmarshal([]byte(raw), &result) != nil {
		fail(w, 502, "清理预览失败，请核对 Docker 权限及发布备份可读性")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, result)
}

func (a *App) dockerCleanupHTTP(w http.ResponseWriter, r *http.Request) {
	u, ok := a.require(w, r, "")
	if !ok {
		return
	}
	s, err := a.store.server(r.PathValue("id"))
	if err != nil {
		fail(w, 404, "服务器不存在")
		return
	}
	if s.ReadOnly {
		fail(w, 403, "服务器处于只读模式，禁止清理 Docker 资源")
		return
	}
	var in struct {
		Items            []cleanupSelection `json:"items"`
		Confirmed        bool               `json:"confirmed"`
		VolumesConfirmed bool               `json:"volumesConfirmed"`
	}
	if !decode(w, r, &in) {
		return
	}
	if !in.Confirmed || len(in.Items) == 0 || len(in.Items) > 200 {
		fail(w, 400, "请预览并确认 1–200 个清理对象")
		return
	}
	seen := map[string]bool{}
	for _, item := range in.Items {
		kindOK := item.Kind == "dangling" || item.Kind == "image" || item.Kind == "container" || item.Kind == "network" || item.Kind == "volume" || item.Kind == "cache"
		key := item.Kind + ":" + item.ID
		if !kindOK || !regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$`).MatchString(item.ID) || !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(item.Fingerprint) || seen[key] || (item.Kind == "volume" && !in.VolumesConfirmed) {
			fail(w, 400, "清理对象无效、重复或尚未确认数据卷永久删除")
			return
		}
		seen[key] = true
	}
	a.startRemoteTask(w, s, u, "cleanup", "docker", "Docker 资源清理", "docker_cleanup.py", map[string]any{"action": "cleanup", "items": in.Items}, 20*time.Minute)
}
