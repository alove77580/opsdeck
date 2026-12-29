// 作者：Lethe；创建日期：2026-10-15。
package app

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"time"

	"autoship/internal/transport"
)

type backupEntry struct {
	Protected  string    `json:"protected"`  // 被现存容器配置或挂载引用时的保护原因
	TaskID     string    `json:"taskId"`     // 备份对应的任务编号
	Path       string    `json:"path"`       // 任务记录中的远端备份路径
	Target     string    `json:"target"`     // 发布目标编号
	TargetName string    `json:"targetName"` // 发布目标名称
	Kind       string    `json:"kind"`       // 发布或恢复类型
	Status     string    `json:"status"`     // 任务状态
	Created    time.Time `json:"created"`    // 清单中的备份完成时间，旧记录仅回退到任务开始时间
	Size       int64     `json:"size"`       // 文件实际占用的逻辑字节数，不跟随软链接
	Exists     bool      `json:"exists"`     // 远端目录是否存在
	Problem    string    `json:"problem"`    // 路径或读取异常原因
}

func defaultBackupPolicy(p BackupPolicy) BackupPolicy {
	if p.IntervalHours == 0 {
		p.IntervalHours = 24
	}
	if p.KeepCount == 0 {
		p.KeepCount = 5
	}
	return p
}

// beginBackupMaintenance 与发布预留共用一把锁，避免删除与恢复并发。
func (a *App) beginBackupMaintenance(id string, write bool) (Server, []backupEntry, BackupPolicy, error) {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	var server Server
	for _, s := range a.store.state.Servers {
		if s.ID == id {
			server = s
			break
		}
	}
	if server.ID == "" {
		return server, nil, BackupPolicy{}, errors.New("服务器不存在")
	}
	policy := defaultBackupPolicy(a.store.state.BackupPolicies[id])
	if a.backupBusy[id] {
		return server, nil, policy, errors.New("该服务器正在维护备份，请稍后重试")
	}
	if write {
		if server.ReadOnly {
			return server, nil, policy, errors.New("服务器处于只读模式，禁止删除备份")
		}
		if _, err := os.Stat(filepath.Join(a.store.dir, "maintenance.lock")); err == nil {
			return server, nil, policy, errors.New("工具正在升级维护")
		}
		for _, t := range a.store.state.Tasks {
			if t.ServerID == id && activeStatus(t.Status) {
				return server, nil, policy, errors.New("服务器有运行或待核对任务，暂不能清理备份")
			}
		}
	}
	entries := []backupEntry{}
	for _, t := range a.store.state.Tasks {
		if t.ServerID == id && t.BackupPath != "" && t.BackupDeletedAt == nil {
			var at time.Time
			if t.Started != nil {
				at = *t.Started
			}
			entries = append(entries, backupEntry{TaskID: t.ID, Path: t.BackupPath, Target: t.Target, TargetName: t.TargetName, Kind: t.Kind, Status: releaseStatus(t), Created: at})
		}
	}
	if a.backupBusy == nil {
		a.backupBusy = map[string]bool{}
	}
	a.backupBusy[id] = true
	return server, entries, policy, nil
}
func (a *App) endBackupMaintenance(id string) {
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	delete(a.backupBusy, id)
}

// 远端只处理状态文件中登记的任务目录，不递归扫描或删除用户的其他文件夹。
func (a *App) remoteBackups(ctx context.Context, s Server, entries []backupEntry, action string) ([]backupEntry, error) {
	if len(entries) == 0 {
		return []backupEntry{}, nil
	}
	c, _, err := a.connect(ctx, s)
	if err != nil {
		return nil, errors.New("SSH 连接失败，未确认备份操作结果")
	}
	defer c.Close()
	text, err := transport.Run(ctx, c, remoteCommand("backups.py"), payload(map[string]any{"serverId": s.ID, "entries": entries, "action": action}), nil)
	if err != nil {
		return nil, errors.New("远端备份操作失败或连接中断，请刷新列表核对")
	}
	var result []backupEntry
	if json.Unmarshal([]byte(text), &result) != nil || len(result) != len(entries) {
		return nil, errors.New("远端备份响应无效，请刷新列表核对")
	}
	return result, nil
}

func (a *App) listBackups(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	id := r.PathValue("id")
	s, entries, policy, err := a.beginBackupMaintenance(id, false)
	if err != nil {
		fail(w, 409, err.Error())
		return
	}
	defer a.endBackupMaintenance(id)
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	entries, err = a.remoteBackups(ctx, s, entries, "list")
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Created.After(entries[j].Created) })
	writeJSON(w, 200, map[string]any{"entries": entries, "policy": policy})
}

// 策略读取不依赖 SSH，远端离线时管理员仍能查看和关闭自动清理。
func (a *App) getBackupPolicy(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	id := r.PathValue("id")
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	for _, s := range a.store.state.Servers {
		if s.ID == id {
			writeJSON(w, 200, defaultBackupPolicy(a.store.state.BackupPolicies[id]))
			return
		}
	}
	fail(w, 404, "服务器不存在")
}
func (a *App) saveBackupPolicy(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	var in struct {
		Enabled       bool `json:"enabled"`
		IntervalHours int  `json:"intervalHours"`
		KeepCount     int  `json:"keepCount"`
	}
	if !decode(w, r, &in) {
		return
	}
	if in.IntervalHours < 1 || in.IntervalHours > 8760 || in.KeepCount < 1 || in.KeepCount > 1000 {
		fail(w, 400, "清理间隔须为 1–8760 小时，保留份数须为 1–1000")
		return
	}
	id := r.PathValue("id")
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	found := false
	for _, s := range a.store.state.Servers {
		if s.ID == id {
			found = true
			if s.ReadOnly && in.Enabled {
				fail(w, 403, "只读服务器不能开启自动清理")
				return
			}
			break
		}
	}
	if !found {
		fail(w, 404, "服务器不存在")
		return
	}
	if a.backupBusy[id] {
		fail(w, 409, "备份维护进行中，请稍后修改策略")
		return
	}
	if a.store.state.BackupPolicies == nil {
		a.store.state.BackupPolicies = map[string]BackupPolicy{}
	}
	old, existed := a.store.state.BackupPolicies[id]
	p := old
	// 修改设置后从保存时间重新计时，避免开启开关时立即删除历史备份。
	now := time.Now()
	next := now.Add(time.Duration(in.IntervalHours) * time.Hour)
	p.Enabled, p.IntervalHours, p.KeepCount, p.NextRunAt = in.Enabled, in.IntervalHours, in.KeepCount, &next
	a.store.state.BackupPolicies[id] = p
	if err := a.store.saveLocked(); err != nil {
		if existed {
			a.store.state.BackupPolicies[id] = old
		} else {
			delete(a.store.state.BackupPolicies, id)
		}
		fail(w, 500, "备份策略保存失败")
		return
	}
	writeJSON(w, 200, p)
}

// cleanupCandidates 按发布目标分别计数；异常目录不计作可用备份，也不自动删除。
func cleanupCandidates(entries []backupEntry, keep int) []backupEntry {
	sorted := append([]backupEntry(nil), entries...)
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].Created.Equal(sorted[j].Created) {
			return sorted[i].TaskID > sorted[j].TaskID
		}
		return sorted[i].Created.After(sorted[j].Created)
	})
	counts := map[string]int{}
	result := []backupEntry{}
	for _, entry := range sorted {
		if entry.Created.IsZero() || entry.Problem != "" || !entry.Exists || activeStatus(entry.Status) || entry.Status == "scheduled" {
			continue
		}
		key := entry.Kind + ":" + entry.Target
		// 失败任务可能仅留下上传目录，不得挤掉最近的有效备份。
		valid := entry.Status == "succeeded" || entry.Status == "partial" || entry.Status == "rolled_back" || entry.Status == ""
		if valid && counts[key] < keep {
			counts[key]++
			continue
		}
		if counts[key] >= keep && entry.Protected == "" {
			result = append(result, entry)
		}
	}
	return result
}

func (a *App) cleanBackups(ctx context.Context, id, taskID string, automatic bool) (int, error) {
	s, entries, policy, err := a.beginBackupMaintenance(id, true)
	if err != nil {
		return 0, err
	}
	defer a.endBackupMaintenance(id)
	// 调度列表生成后策略可能被修改，取得维护锁后再次核对最新策略。
	if automatic && (!policy.Enabled || policy.NextRunAt != nil && time.Now().Before(*policy.NextRunAt)) {
		return 0, nil
	}
	selected := []backupEntry{}
	if taskID != "" {
		for _, e := range entries {
			if e.TaskID == taskID {
				selected = append(selected, e)
			}
		}
		if len(selected) == 0 {
			return 0, errors.New("备份不存在或已删除")
		}
	} else {
		entries, err = a.remoteBackups(ctx, s, entries, "list")
		if err == nil {
			selected = cleanupCandidates(entries, max(1, policy.KeepCount))
		}
	}
	var deleted []backupEntry
	if err == nil {
		deleted, err = a.remoteBackups(ctx, s, selected, "delete")
	}
	count := 0
	if err == nil {
		for _, e := range deleted {
			if e.Problem != "" || e.Exists {
				err = errors.New("部分备份未删除，请刷新列表查看具体目录异常")
				continue
			}
			// 每个目录删除后单独持久化，保留任务日志，并禁止再使用该备份回滚。
			now := time.Now()
			if saveErr := a.updateTask(e.TaskID, func(t *Task) {
				t.BackupDeletedAt = &now
				t.Events = append(t.Events, Event{At: now, Message: "备份文件已清理，发布记录保留；该备份不可再用于恢复。"})
			}); saveErr != nil {
				err = errors.New("备份已删除但记录保存失败，请刷新列表核对")
			} else {
				count++
			}
		}
	}
	if taskID == "" {
		a.store.mu.Lock()
		if a.store.state.BackupPolicies == nil {
			a.store.state.BackupPolicies = map[string]BackupPolicy{}
		}
		old, existed := a.store.state.BackupPolicies[id]
		p := defaultBackupPolicy(old)
		now := time.Now()
		p.LastAttempt = &now
		next := now.Add(time.Duration(p.IntervalHours) * time.Hour)
		p.NextRunAt = &next
		p.LastError = ""
		if err == nil {
			p.LastSuccess = &now
		} else {
			p.LastError = err.Error()
		}
		a.store.state.BackupPolicies[id] = p
		if saveErr := a.store.saveLocked(); saveErr != nil {
			if existed {
				a.store.state.BackupPolicies[id] = old
			} else {
				delete(a.store.state.BackupPolicies, id)
			}
			err = errors.New("清理结果保存失败，请刷新列表核对")
		}
		a.store.mu.Unlock()
	}
	return count, err
}
func (a *App) cleanupBackupsHTTP(w http.ResponseWriter, r *http.Request) {
	a.backupDeleteResponse(w, r, "")
}
func (a *App) deleteBackupHTTP(w http.ResponseWriter, r *http.Request) {
	a.backupDeleteResponse(w, r, r.PathValue("task"))
}
func (a *App) backupDeleteResponse(w http.ResponseWriter, r *http.Request, taskID string) {
	if _, ok := a.require(w, r, ""); !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Minute)
	defer cancel()
	count, err := a.cleanBackups(ctx, r.PathValue("id"), taskID, false)
	if err != nil {
		fail(w, 409, err.Error())
		return
	}
	writeJSON(w, 200, map[string]int{"deleted": count})
}

// RunBackupScheduler 仅由正式启动入口启动；应用关闭时取消上下文即可停止。
func (a *App) RunBackupScheduler(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-ticker.C:
			a.store.mu.Lock()
			ids := []string{}
			for _, s := range a.store.state.Servers {
				p := defaultBackupPolicy(a.store.state.BackupPolicies[s.ID])
				if !p.Enabled || s.ReadOnly || a.backupBusy[s.ID] {
					continue
				}
				if p.NextRunAt == nil || !now.Before(*p.NextRunAt) {
					ids = append(ids, s.ID)
				}
			}
			a.store.mu.Unlock()
			for _, id := range ids {
				if ctx.Err() != nil {
					return
				}
				runCtx, cancel := context.WithTimeout(ctx, 10*time.Minute)
				_, err := a.cleanBackups(runCtx, id, "", true)
				cancel()
				if err != nil {
					log.Printf("服务器 %s 自动备份清理未完成：%v", id, err)
				}
			}
		}
	}
}
