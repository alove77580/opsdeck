// 作者：Lethe；创建日期：2026-10-15。
package app

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

var artifactIDPattern = regexp.MustCompile(`^[a-f0-9]{32}$`)

func defaultArtifactPolicy(policy ArtifactPolicy) ArtifactPolicy {
	if policy.GroupBy != "kind" {
		policy.GroupBy = "filename"
	}
	if policy.KeepCount < 1 || policy.KeepCount > 1000 {
		policy.KeepCount = 5
	}
	return policy
}

// artifactFilename 仅允许 uploads 内工具生成的随机编号，原始文件名不能参与删除路径拼接。
func (s *Store) artifactFilename(id string) (string, error) {
	if !artifactIDPattern.MatchString(id) {
		return "", errors.New("安装包编号无效")
	}
	root := filepath.Join(s.dir, "uploads")
	info, err := os.Lstat(root)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("安装包目录不可用或是软链接")
	}
	return filepath.Join(root, id), nil
}

// recoverArtifactDeletes 只处理编号符合规则的删除暂存文件，不扫描或删除其他未登记文件。
func (s *Store) recoverArtifactDeletes() error {
	root := filepath.Join(s.dir, "uploads")
	info, err := os.Lstat(root)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New("安装包目录不可用或是软链接")
	}
	entries, err := os.ReadDir(root)
	if err != nil {
		return errors.New("无法检查安装包删除暂存状态")
	}
	registered := map[string]bool{}
	for _, a := range s.state.Artifacts {
		registered[a.ID] = true
	}
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name(), ".deleting") {
			continue
		}
		id := strings.TrimSuffix(entry.Name(), ".deleting")
		if !artifactIDPattern.MatchString(id) {
			continue
		}
		staged := filepath.Join(root, entry.Name())
		info, err := os.Lstat(staged)
		if err != nil || !info.Mode().IsRegular() {
			return errors.New("安装包删除暂存文件异常，请人工核对")
		}
		if registered[id] {
			original := filepath.Join(root, id)
			if _, err = os.Lstat(original); !os.IsNotExist(err) {
				return errors.New("安装包原文件与删除暂存状态冲突，请人工核对")
			}
			if err = os.Rename(staged, original); err != nil {
				return errors.New("无法恢复未提交删除的安装包文件")
			}
		} else if err = os.Remove(staged); err != nil {
			return errors.New("安装包删除暂存文件清理失败，将在下次检查重试")
		}
	}
	return nil
}

func (a *App) artifactProtectedLocked(id string) string {
	for _, task := range a.store.state.Tasks {
		if task.ArtifactID == id && (activeStatus(task.Status) || task.Status == "scheduled") {
			if task.Status == "interrupted" {
				return "待核对的中断任务仍引用此包"
			}
			return "定时、排队或执行中的发布任务正在使用"
		}
	}
	return ""
}

// deleteArtifactLocked 与任务预留共用存储锁，文件先暂存，记录提交失败时恢复原文件。
func (a *App) deleteArtifactLocked(id string) (bool, error) {
	if reason := a.artifactProtectedLocked(id); reason != "" {
		return false, errors.New(reason)
	}
	index := -1
	for i, artifact := range a.store.state.Artifacts {
		if artifact.ID == id {
			index = i
			break
		}
	}
	if index < 0 {
		return false, errors.New("安装包不存在或已删除")
	}
	filename, err := a.store.artifactFilename(id)
	if err != nil {
		return false, err
	}
	staged := filename + ".deleting"
	if _, err := os.Lstat(staged); !os.IsNotExist(err) {
		return false, errors.New("安装包存在未处理的删除暂存文件，请稍后重试")
	}
	exists := true
	info, err := os.Lstat(filename)
	if os.IsNotExist(err) {
		exists = false
	} else if err != nil || !info.Mode().IsRegular() {
		return false, errors.New("安装包文件不可访问或不是普通文件")
	}
	if exists {
		if err = os.Rename(filename, staged); err != nil {
			return false, errors.New("安装包文件暂时无法删除，请检查占用和权限")
		}
	}
	previous := a.store.state.Artifacts
	updated := append([]Artifact{}, previous[:index]...)
	updated = append(updated, previous[index+1:]...)
	a.store.state.Artifacts = updated
	if err = a.store.saveLocked(); err != nil {
		a.store.state.Artifacts = previous
		if exists {
			if restoreErr := os.Rename(staged, filename); restoreErr != nil {
				return false, errors.New("安装包记录保存失败且文件恢复未完成，请停止发布并检查存储")
			}
		}
		return false, errors.New("安装包删除记录保存失败，原文件已保留")
	}
	if exists {
		if err = os.Remove(staged); err != nil {
			return true, errors.New("安装包记录已删除，但文件清理未完成，将在后台重试")
		}
	}
	return true, nil
}

// artifactRetentionCandidates 按选定范围分组，保留最新份数并额外保护使用中的旧包。
func artifactRetentionCandidates(artifacts []Artifact, tasks []Task, keep int, preserveID string, groupBy string) []string {
	sorted := append([]Artifact(nil), artifacts...)
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].Created.Equal(sorted[j].Created) {
			return sorted[i].ID > sorted[j].ID
		}
		return sorted[i].Created.After(sorted[j].Created)
	})
	protected := map[string]bool{preserveID: true}
	for _, task := range tasks {
		if (activeStatus(task.Status) || task.Status == "scheduled") && task.ArtifactID != "" {
			protected[task.ArtifactID] = true
		}
	}
	counts := map[string]int{}
	result := []string{}
	for _, artifact := range sorted {
		key := artifact.Kind
		if isCloudMode() {
			key = artifact.WorkspaceID + "\x00" + key
		}
		if groupBy != "kind" {
			key += "\x00" + artifact.Name
		}
		counts[key]++
		if counts[key] > keep && !protected[artifact.ID] {
			result = append(result, artifact.ID)
		}
	}
	return result
}

func (a *App) getArtifactPolicy(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	if isCloudMode() {
		writeJSON(w, 200, defaultArtifactPolicy(a.store.state.WorkspaceArtifactPolicies[requestWorkspaceID(r)]))
		return
	}
	writeJSON(w, 200, defaultArtifactPolicy(a.store.state.ArtifactPolicy))
}
func (a *App) saveArtifactPolicy(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	var in struct {
		Enabled   bool   `json:"enabled"`
		KeepCount int    `json:"keepCount"`
		GroupBy   string `json:"groupBy"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.GroupBy == "" {
		in.GroupBy = "filename"
	}
	if in.GroupBy != "filename" && in.GroupBy != "kind" {
		fail(w, 400, "安装包分组方式无效")
		return
	}
	if in.KeepCount < 1 || in.KeepCount > 1000 {
		fail(w, 400, "安装包保留份数须为 1–1000")
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	if isCloudMode() {
		if a.store.state.WorkspaceArtifactPolicies == nil {
			a.store.state.WorkspaceArtifactPolicies = map[string]ArtifactPolicy{}
		}
		id := requestWorkspaceID(r)
		previous, existed := a.store.state.WorkspaceArtifactPolicies[id]
		policy := defaultArtifactPolicy(previous)
		policy.Enabled, policy.KeepCount, policy.GroupBy = in.Enabled, in.KeepCount, in.GroupBy
		a.store.state.WorkspaceArtifactPolicies[id] = policy
		if err := a.store.saveLocked(); err != nil {
			if existed {
				a.store.state.WorkspaceArtifactPolicies[id] = previous
			} else {
				delete(a.store.state.WorkspaceArtifactPolicies, id)
			}
			fail(w, 500, "保存工作区安装包策略失败")
			return
		}
		writeJSON(w, 200, policy)
		return
	}
	previous := a.store.state.ArtifactPolicy
	policy := defaultArtifactPolicy(previous)
	policy.Enabled, policy.KeepCount, policy.GroupBy = in.Enabled, in.KeepCount, in.GroupBy
	a.store.state.ArtifactPolicy = policy
	if err := a.store.saveLocked(); err != nil {
		a.store.state.ArtifactPolicy = previous
		fail(w, 500, "安装包保留策略保存失败")
		return
	}
	writeJSON(w, 200, policy)
}
func (a *App) deleteArtifactHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	if _, err := os.Stat(filepath.Join(a.store.dir, "maintenance.lock")); err == nil {
		fail(w, 409, "工具正在升级维护，暂不能删除安装包")
		return
	}
	if err := a.store.recoverArtifactDeletes(); err != nil {
		fail(w, 409, err.Error())
		return
	}
	_, err := a.deleteArtifactLocked(r.PathValue("id"))
	if err != nil {
		fail(w, 409, err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (a *App) cleanupArtifacts(automatic bool, preserveID string) (int, error) {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	if _, err := os.Stat(filepath.Join(a.store.dir, "maintenance.lock")); err == nil {
		if automatic {
			return 0, nil
		}
		return 0, errors.New("工具正在升级维护，暂不能清理安装包")
	}
	if err := a.store.recoverArtifactDeletes(); err != nil {
		return 0, a.recordArtifactCleanupLocked(0, err)
	}
	policy := defaultArtifactPolicy(a.store.state.ArtifactPolicy)
	if automatic && !policy.Enabled && !isCloudMode() {
		return 0, nil
	}
	candidates := artifactRetentionCandidates(a.store.state.Artifacts, a.store.state.Tasks, policy.KeepCount, preserveID, policy.GroupBy)
	if isCloudMode() {
		candidates = nil
		groups := map[string][]Artifact{}
		for _, v := range a.store.state.Artifacts {
			groups[v.WorkspaceID] = append(groups[v.WorkspaceID], v)
		}
		for id, items := range groups {
			p := defaultArtifactPolicy(a.store.state.WorkspaceArtifactPolicies[id])
			if automatic && !p.Enabled {
				continue
			}
			candidates = append(candidates, artifactRetentionCandidates(items, a.store.state.Tasks, p.KeepCount, preserveID, p.GroupBy)...)
		}
	}
	count := 0
	var cleanupErr error
	for _, id := range candidates {
		deleted, err := a.deleteArtifactLocked(id)
		if deleted {
			count++
		}
		if err != nil {
			cleanupErr = err
			break
		}
	}
	return count, a.recordArtifactCleanupLocked(count, cleanupErr)
}

// 清理记录保存失败不会撤销此前已经完成的文件删除，界面需刷新实际列表核对。
func (a *App) recordArtifactCleanupLocked(count int, cleanupErr error) error {
	previous := a.store.state.ArtifactPolicy
	policy := defaultArtifactPolicy(previous)
	now := time.Now()
	policy.LastAttempt, policy.LastDeleted, policy.LastError = &now, count, ""
	if cleanupErr == nil {
		policy.LastSuccess = &now
	} else {
		policy.LastError = cleanupErr.Error()
	}
	a.store.state.ArtifactPolicy = policy
	if err := a.store.saveLocked(); err != nil {
		a.store.state.ArtifactPolicy = previous
		return errors.New("安装包清理结果保存失败，请刷新仓库核对")
	}
	return cleanupErr
}

func (a *App) cleanupArtifactsHTTP(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	if isCloudMode() {
		a.store.mu.Lock()
		defer a.store.mu.Unlock()
		items := []Artifact{}
		for _, v := range a.store.state.Artifacts {
			if v.WorkspaceID == requestWorkspaceID(r) {
				items = append(items, v)
			}
		}
		p := defaultArtifactPolicy(a.store.state.WorkspaceArtifactPolicies[requestWorkspaceID(r)])
		count := 0
		for _, id := range artifactRetentionCandidates(items, a.store.state.Tasks, p.KeepCount, "", p.GroupBy) {
			deleted, err := a.deleteArtifactLocked(id)
			if err != nil {
				fail(w, 409, err.Error())
				return
			}
			if deleted {
				count++
			}
		}
		writeJSON(w, 200, map[string]int{"deleted": count})
		return
	}
	count, err := a.cleanupArtifacts(false, "")
	if err != nil {
		fail(w, 409, err.Error())
		return
	}
	writeJSON(w, 200, map[string]int{"deleted": count})
}

// importLocalArtifactHTTP 仅在本机 Sidecar 令牌模式下启用，绕过 HTTP 整包上传，直接流式校验并入库本机大文件。
func (a *App) importLocalArtifactHTTP(w http.ResponseWriter, r *http.Request) {
	if !a.hasValidLocalToken(r) {
		fail(w, 403, "仅本机直连模式支持免上传导入")
		return
	}
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	var in struct {
		Path string `json:"path"`
		Kind string `json:"kind"`
	}
	if !decode(w, r, &in) {
		return
	}
	sourcePath := strings.TrimSpace(in.Path)
	if sourcePath == "" || strings.ContainsAny(sourcePath, "\x00\r\n") || !filepath.IsAbs(sourcePath) {
		fail(w, 400, "请提供有效的本机绝对文件路径")
		return
	}
	info, err := os.Lstat(sourcePath)
	if err != nil {
		if os.IsNotExist(err) {
			fail(w, 400, "指定本机文件不存在")
			return
		}
		fail(w, 400, "无法读取指定本机文件")
		return
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		fail(w, 400, "仅允许导入本机普通文件，不支持目录或软链接")
		return
	}
	limit := uploadSizeLimit()
	if info.Size() <= 0 || info.Size() > limit {
		fail(w, 400, "本机文件为空或超过大小限制")
		return
	}
	name := filepath.Base(sourcePath)
	extKind := ""
	switch strings.ToLower(filepath.Ext(name)) {
	case ".zip":
		extKind = "site"
	case ".jar":
		extKind = "jar"
	}
	if extKind == "" {
		fail(w, 400, "仅支持 .zip 和 .jar")
		return
	}
	kind := strings.TrimSpace(in.Kind)
	if kind == "" {
		kind = extKind
	} else if kind != extKind {
		fail(w, 400, "文件扩展名与指定的安装包类型不匹配")
		return
	}
	src, err := os.Open(sourcePath)
	if err != nil {
		fail(w, 400, "无法打开本机文件，请检查文件权限")
		return
	}
	defer src.Close()
	artifact := Artifact{ID: newID(), Name: name, Kind: kind, Created: time.Now()}
	filename := filepath.Join(a.store.dir, "uploads", artifact.ID)
	dst, err := os.OpenFile(filename, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		fail(w, 500, "无法创建暂存文件")
		return
	}
	keep := false
	defer func() {
		if !keep {
			_ = os.Remove(filename)
		}
	}()
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(dst, hash), io.LimitReader(src, limit+1))
	closeErr := dst.Close()
	if err != nil || closeErr != nil || n > limit {
		fail(w, 400, "本机文件读取失败或超过大小限制")
		return
	}
	artifact.Size = n
	artifact.SHA256 = hex.EncodeToString(hash.Sum(nil))
	artifact.Root, artifact.Expanded, err = inspectArchive(filename, kind)
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	if kind == "jar" {
		artifact.UploadDirs = jarUploadDirs(filename)
	}
	a.store.mu.Lock()
	artifact.Created = time.Now()
	a.store.state.Artifacts = append(a.store.state.Artifacts, artifact)
	err = a.store.saveLocked()
	if err != nil {
		a.store.state.Artifacts = a.store.state.Artifacts[:len(a.store.state.Artifacts)-1]
	}
	a.store.mu.Unlock()
	if err != nil {
		fail(w, 500, "安装包记录保存失败")
		return
	}
	keep = true
	_, _ = a.cleanupArtifacts(true, artifact.ID)
	writeJSON(w, 201, artifact)
}

// RunArtifactScheduler 释放任务占用后重试保留策略，并处理此前已提交的删除暂存文件。
func (a *App) RunArtifactScheduler(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if _, err := a.cleanupArtifacts(true, ""); err != nil {
				log.Printf("安装包自动清理未完成：%v", err)
			}
		}
	}
}
