// 作者：Lethe；创建日期：2026-12-20。
package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// accountDeletePreview 描述不可逆删除的范围；组织阻塞可以通过显式解散解除。
type accountDeletePreview struct {
	UserID       string         `json:"userId"`       // 账号编号
	Username     string         `json:"username"`     // 确认用登录名
	Blockers     []string       `json:"blockers"`     // 全部阻塞说明
	HardBlockers []string       `json:"hardBlockers"` // 不能通过解散组织解除的阻塞
	Counts       map[string]int `json:"counts"`       // 清理数量
	Retained     map[string]any `json:"retained"`     // 保留快照及说明
}

// accountPurgeManifest 在任何破坏性操作前落盘，跨文件中断后仍能准确找回待清理文件与工作区。
type accountPurgeManifest struct {
	UserID       string          `json:"userId"`       // 删除账号
	WorkspaceIDs map[string]bool `json:"workspaceIds"` // 经过所有权校验的工作区集合
	ImageIDs     []string        `json:"imageIds"`     // 账号图片文件
	ArtifactIDs  []string        `json:"artifactIds"`  // 工作区安装包文件
	TaskIDs      []string        `json:"taskIds"`      // 工作区任务日志
	DissolveOrgs bool            `json:"dissolveOrgs"` // 管理员明确同意解散非空组织
	Audit        auditEntry      `json:"audit"`        // 删除审计的脱敏快照，供恢复时幂等补写
}

func keepAccountData[T any](items []T, keep func(T) bool) []T {
	out := make([]T, 0, len(items))
	for _, item := range items {
		if keep(item) {
			out = append(out, item)
		}
	}
	return out
}

// revokeAccountCredentials 撤销普通会话、记住登录凭证及未兑换桌面授权码；设备列表由会话派生。
func (a *App) revokeAccountCredentials(id string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	for key, s := range a.sessions {
		if s.User.ID == id {
			delete(a.sessions, key)
		}
	}
	for key, grant := range a.desktopCodes {
		if grant.UserID == id {
			delete(a.desktopCodes, key)
		}
	}
	return a.saveSessionsLocked()
}

func (a *App) purgeManifestPath(id string) string {
	return filepath.Join(a.store.dir, "account-purges", sessionKey(id)+".json")
}

// checkAccountRelayStore 避免中继加载器忽略损坏文件后将原文件覆盖为空集合。
func (a *App) checkAccountRelayStore() error {
	raw, err := os.ReadFile(filepath.Join(a.store.dir, "relay-nodes.json"))
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	var data relayStoreFile
	if len(raw) > 4<<20 || json.Unmarshal(raw, &data) != nil {
		return errors.New("中继数据文件无效，请恢复后再删除账号")
	}
	return nil
}

// accountDeletionPlanLocked 调用方持有工作区锁；预览与执行共用相同的范围计算。
func (a *App) accountDeletionPlanLocked(ctx context.Context, actor User, id string, dissolve bool) (accountDeletePreview, accountPurgeManifest, error) {
	p := accountDeletePreview{UserID: id, Blockers: []string{}, HardBlockers: []string{}, Counts: map[string]int{}, Retained: map[string]any{}}
	m := accountPurgeManifest{UserID: id, WorkspaceIDs: map[string]bool{}, DissolveOrgs: dissolve}
	for _, key := range []string{"personalWorkspaces", "emptyOwnedOrgs", "sharedOwnedOrgs", "joinedOrgs", "members", "invites", "servers", "databases", "artifacts", "tasks", "scripts", "oauthBindings", "pointsLedger", "aiConversations", "aiMemories", "aiImages", "aiRecords", "sessions", "rememberTokens", "desktopTokens", "devices", "relayNodes"} {
		p.Counts[key] = 0
	}
	if id == actor.ID {
		p.HardBlockers = append(p.HardBlockers, "不能删除当前登录账号")
	}
	a.store.mu.RLock()
	var target User
	for _, u := range a.store.state.Users {
		if u.ID == id {
			target = u
			break
		}
	}
	a.store.mu.RUnlock()
	if target.ID == "" && a.accountState(ctx, id) != "deleting" {
		return p, m, httpError(404, "账号不存在")
	}
	p.Username = target.Username
	var otherSuper int
	if err := a.collab.db.QueryRowContext(ctx, `SELECT COUNT(DISTINCT l.user_id) FROM account_lifecycle l JOIN user_roles ur ON ur.user_id=l.user_id JOIN roles r ON r.id=ur.role_id WHERE l.state='active' AND r.enabled=1 AND r.system_kind='super' AND l.user_id<>?`, id).Scan(&otherSuper); err != nil {
		return p, m, err
	}
	// 旧状态与订阅禁用标志也必须有效，不能把不可登录账号当作兜底管理员。
	if otherSuper > 0 {
		rows, err := a.collab.db.QueryContext(ctx, `SELECT DISTINCT l.user_id FROM account_lifecycle l JOIN user_roles ur ON ur.user_id=l.user_id JOIN roles r ON r.id=ur.role_id WHERE l.state='active' AND r.enabled=1 AND r.system_kind='super' AND l.user_id<>?`, id)
		if err != nil {
			return p, m, err
		}
		valid := map[string]bool{}
		for rows.Next() {
			var uid string
			if err = rows.Scan(&uid); err != nil {
				rows.Close()
				return p, m, err
			}
			valid[uid] = true
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return p, m, err
		}
		otherSuper = 0
		a.store.mu.RLock()
		for _, u := range a.store.state.Users {
			if valid[u.ID] && !u.Disabled && !a.store.state.Subscriptions[u.ID].Disabled {
				otherSuper++
			}
		}
		a.store.mu.RUnlock()
	}
	if otherSuper == 0 {
		p.HardBlockers = append(p.HardBlockers, "必须保留至少一名有效的超级管理员")
	}
	handover, err := handoverBlockers(ctx, a.collab.db, id)
	if err != nil {
		return p, m, err
	}
	for _, reason := range handover {
		p.HardBlockers = append(p.HardBlockers, "删除前请先移交："+reason)
	}
	for _, ws := range a.workspaces.data.Workspaces {
		if ws.OwnerUserID == id {
			if ws.Type == "personal" {
				p.Counts["personalWorkspaces"]++
				m.WorkspaceIDs[ws.ID] = true
				continue
			}
			others := false
			for _, member := range a.workspaces.data.Members {
				if member.WorkspaceID == ws.ID && member.UserID != id {
					others = true
					break
				}
			}
			if others {
				p.Counts["sharedOwnedOrgs"]++
				if !dissolve {
					p.Blockers = append(p.Blockers, "组织「"+ws.Name+"」含其他成员，请先转让或勾选解散组织")
				}
			} else {
				p.Counts["emptyOwnedOrgs"]++
			}
			// 预览始终展示选择解散后的完整影响范围。
			m.WorkspaceIDs[ws.ID] = true
		} else {
			for _, member := range a.workspaces.data.Members {
				if member.WorkspaceID == ws.ID && member.UserID == id && ws.Type == "org" {
					p.Counts["joinedOrgs"]++
					break
				}
			}
		}
	}
	for _, member := range a.workspaces.data.Members {
		if member.UserID == id || m.WorkspaceIDs[member.WorkspaceID] {
			p.Counts["members"]++
		}
	}
	for _, inv := range a.workspaces.data.Invites {
		if inv.CreatedBy == id || m.WorkspaceIDs[inv.WorkspaceID] {
			p.Counts["invites"]++
		}
	}
	a.store.mu.RLock()
	s := &a.store.state
	for _, v := range s.Servers {
		if m.WorkspaceIDs[v.WorkspaceID] {
			p.Counts["servers"]++
		}
	}
	for _, v := range s.Databases {
		if m.WorkspaceIDs[v.WorkspaceID] {
			p.Counts["databases"]++
		}
	}
	for _, v := range s.Artifacts {
		if m.WorkspaceIDs[v.WorkspaceID] {
			p.Counts["artifacts"]++
			m.ArtifactIDs = append(m.ArtifactIDs, v.ID)
		}
	}
	for _, v := range s.Tasks {
		if m.WorkspaceIDs[v.WorkspaceID] {
			p.Counts["tasks"]++
			m.TaskIDs = append(m.TaskIDs, v.ID)
			if activeStatus(v.Status) || v.Status == "scheduled" {
				p.HardBlockers = append(p.HardBlockers, "工作区存在执行中、待核对或定时任务，请先处理任务："+v.ID)
			}
		}
	}
	for _, v := range s.Scripts {
		if m.WorkspaceIDs[v.WorkspaceID] {
			p.Counts["scripts"]++
		}
	}
	for _, v := range s.AIMemories {
		if v.ActorID == id {
			p.Counts["aiMemories"]++
		}
	}
	for _, v := range s.AIConversations {
		if v.ActorID == id {
			p.Counts["aiConversations"]++
		}
	}
	for _, v := range s.AIRecords {
		if v.ActorID == id {
			p.Counts["aiRecords"]++
			if v.Status == "running" || v.Status == "queued" {
				p.HardBlockers = append(p.HardBlockers, "账号存在进行中的 AI 调用，请结束后重试")
			}
		}
	}
	for key, v := range s.AIImages {
		if v.ActorID == id {
			p.Counts["aiImages"]++
			m.ImageIDs = append(m.ImageIDs, key)
		}
	}
	orders := 0
	for _, v := range s.PaymentOrders {
		if v.UserID == id {
			orders++
		}
	}
	a.store.mu.RUnlock()
	o := a.oauthState()
	o.mu.Lock()
	if o.LoadErr != nil {
		o.mu.Unlock()
		return p, m, o.LoadErr
	}
	for _, v := range o.Bindings {
		if v.UserID == id {
			p.Counts["oauthBindings"]++
		}
	}
	o.mu.Unlock()
	if p.Counts["pointsLedger"], err = a.accountPointsCount(id); err != nil {
		return p, m, err
	}
	if err = a.checkAccountRelayStore(); err != nil {
		return p, m, err
	}
	relays := a.relayState()
	relays.mu.Lock()
	for _, v := range relays.nodes {
		if v.OwnerUserID == id {
			p.Counts["relayNodes"]++
		}
	}
	relays.mu.Unlock()
	a.mu.Lock()
	for _, v := range a.sessions {
		if v.User.ID == id {
			if v.Kind == "remember" {
				p.Counts["rememberTokens"]++
			} else {
				p.Counts["sessions"]++
				p.Counts["devices"]++
			}
		}
	}
	for _, v := range a.desktopCodes {
		if v.UserID == id {
			p.Counts["desktopTokens"]++
		}
	}
	a.mu.Unlock()
	for key, q := range accountPurgeQueries {
		var n int
		if err = a.collab.db.QueryRowContext(ctx, "SELECT COUNT(*) "+q, id).Scan(&n); err != nil {
			return p, m, err
		}
		p.Counts[key] = n
	}
	var audits int
	if err = a.collab.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM audit_events WHERE actor_id=? OR (resource_kind='user' AND resource_id=?)`, id, id).Scan(&audits); err != nil {
		return p, m, err
	}
	p.Retained = map[string]any{"paymentOrders": orders, "auditEvents": audits, "description": "支付订单流水和系统审计快照保留，用于财务对账与安全追溯；共享项目历史与全局配置保留，解除账号关联。自建中继节点将停用、排空并撤销节点令牌。"}
	p.Blockers = append(p.Blockers, p.HardBlockers...)
	return p, m, nil
}

// 这些表的账号归属字段固定在代码内，不接受客户端提供表名或条件。
var accountPurgeQueries = map[string]string{
	"userRoles":              "FROM user_roles WHERE user_id=?",
	"reportingRelations":     "FROM reporting_relations WHERE user_id=?1 OR manager_id=?1",
	"projectMemberships":     "FROM project_members WHERE user_id=?",
	"notificationBindings":   "FROM notification_bindings WHERE user_id=?",
	"inboxMessages":          "FROM inbox_messages WHERE recipient_id=?",
	"notificationDeliveries": "FROM notification_deliveries WHERE recipient_id=?",
	"idempotencyRecords":     "FROM idempotency_records WHERE actor_id=?",
	"workCollaborators":      "FROM work_collaborators WHERE user_id=?",
	"reminderJobs":           "FROM reminder_jobs WHERE work_id IN (SELECT id FROM work_items WHERE assignee_id=?)",
}

func (a *App) adminCommercialDeletePreviewHTTP(w http.ResponseWriter, r *http.Request) {
	actor, ok := a.requireCommercialAdmin(w, r)
	if !ok {
		return
	}
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	a.workspaces.mu.Lock()
	defer a.workspaces.mu.Unlock()
	p, _, err := a.accountDeletionPlanLocked(r.Context(), actor, r.PathValue("id"), false)
	if err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, p)
}

func deleteDissolveOption(w http.ResponseWriter, r *http.Request) (bool, bool) {
	dissolve := r.URL.Query().Get("dissolveOrgs") == "true"
	if r.ContentLength != 0 {
		var in struct {
			DissolveOrgs bool `json:"dissolveOrgs"`
		}
		if !decode(w, r, &in) {
			return false, false
		}
		dissolve = dissolve || in.DissolveOrgs
	}
	return dissolve, true
}

func (a *App) adminCommercialDeleteUserHTTP(w http.ResponseWriter, r *http.Request) {
	actor, ok := a.requireCommercialAdmin(w, r)
	if !ok {
		return
	}
	dissolve, ok := deleteDissolveOption(w, r)
	if !ok {
		return
	}
	if err := a.deleteAccount(r.Context(), actor, r.PathValue("id"), dissolve, requestID(r), true); err != nil {
		failErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// deleteAccount 串行校验并持久化删除意图，任何存储失败都保留 deleting 状态与清单供启动重试。
func (a *App) deleteAccount(ctx context.Context, actor User, id string, dissolve bool, reqID string, commercialOnly ...bool) error {
	a.accountMu.Lock()
	defer a.accountMu.Unlock()
	if id == actor.ID {
		return httpError(409, "不能删除当前登录账号")
	}
	z, err := a.loadAuthz(ctx, actor.ID)
	if err != nil {
		return err
	}
	if !z.has("system.users.manage") || (len(commercialOnly) > 0 && commercialOnly[0] && !z.Super) {
		return httpError(403, "当前账号没有删除用户的权限")
	}
	var targetSuper int
	if err = a.collab.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND r.system_kind='super'`, id).Scan(&targetSuper); err != nil {
		return err
	}
	if !z.Super && (targetSuper > 0 || dissolve) {
		return httpError(403, "仅超级管理员可以删除超级管理员或解散账号组织")
	}
	if a.accountState(ctx, id) == "deleting" {
		return a.purgeUserData(ctx, id)
	}
	a.workspaces.mu.Lock()
	p, m, err := a.accountDeletionPlanLocked(ctx, actor, id, dissolve)
	if err != nil {
		a.workspaces.mu.Unlock()
		return err
	}
	if len(p.Blockers) > 0 {
		a.workspaces.mu.Unlock()
		return httpError(409, strings.Join(p.Blockers, "；"))
	}
	m.Audit = auditEntry{ActorID: actor.ID, ActorName: userDisplay(actor), Action: "user.delete", ResourceKind: "user", ResourceID: id, Before: map[string]any{"id": id, "username": p.Username, "counts": p.Counts, "retained": p.Retained, "dissolveOrgs": dissolve}, RequestID: reqID}
	if err = os.MkdirAll(filepath.Dir(a.purgeManifestPath(id)), 0700); err == nil {
		err = writeDistributionJSON(a.purgeManifestPath(id), m)
	}
	if err != nil {
		a.workspaces.mu.Unlock()
		return err
	}
	err = a.collab.write(ctx, func(tx *sql.Tx) error {
		_, e := tx.ExecContext(ctx, `INSERT INTO account_lifecycle(user_id,state,display_name,operation,operation_id,updated_at) VALUES(?,'deleting',?,'delete',?,?) ON CONFLICT(user_id) DO UPDATE SET state='deleting',operation='delete',operation_id=excluded.operation_id,permission_version=permission_version+1,updated_at=excluded.updated_at`, id, p.Username, newID(), ms(a.now()))
		if e != nil {
			return e
		}
		if e = ensureSuperAdminRemains(ctx, tx); e != nil {
			return e
		}
		return bumpAuthzEpoch(ctx, tx)
	})
	if err == nil {
		for i := range a.workspaces.data.Workspaces {
			if m.WorkspaceIDs[a.workspaces.data.Workspaces[i].ID] {
				a.workspaces.data.Workspaces[i].Deleting = true
			}
		}
		err = a.saveWorkspacesLocked()
	}
	a.workspaces.mu.Unlock()
	if err != nil {
		return err
	}
	if err = a.revokeAccountCredentials(id); err != nil {
		return err
	}
	return a.purgeUserData(ctx, id)
}

// removeAccountFile 仅删除工具自有目录中的普通文件，不跟随目录或文件软链接，不递归删除。
func (a *App) removeAccountFile(dir, name string) error {
	if name == "" || filepath.Base(name) != name || strings.ContainsAny(name, "/\\") || name == "." || name == ".." {
		return errors.New("清理文件名无效")
	}
	root := filepath.Join(a.store.dir, dir)
	info, err := os.Lstat(root)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New("清理目录不是实际目录")
	}
	path := filepath.Join(root, name)
	info, err = os.Lstat(path)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("待清理文件不是普通文件")
	}
	return os.Remove(path)
}

// purgeUserData 先删除文件，再提交元数据，最后移除生命周期。清单贯穿全过程，重试不依赖已删元数据。
func (a *App) purgeUserData(ctx context.Context, id string) error {
	// 恢复可能发生在工作区冻结落盘之前；先阻止其他成员继续往待删组织写入资源。
	a.workspaces.mu.Lock()
	changed := false
	for i := range a.workspaces.data.Workspaces {
		ws := &a.workspaces.data.Workspaces[i]
		if ws.OwnerUserID == id && !ws.Deleting {
			ws.Deleting = true
			changed = true
		}
	}
	var freezeErr error
	if changed {
		freezeErr = a.saveWorkspacesLocked()
	}
	a.workspaces.mu.Unlock()
	if freezeErr != nil {
		return freezeErr
	}
	if err := a.revokeAccountCredentials(id); err != nil {
		return err
	}
	if err := a.checkAccountRelayStore(); err != nil {
		return err
	}
	var m accountPurgeManifest
	raw, err := os.ReadFile(a.purgeManifestPath(id))
	if os.IsNotExist(err) {
		if !a.userExists(id) && a.accountState(ctx, id) != "deleting" {
			return nil
		}
		// 兼容旧版本已进入删除中的账号；没有显式解散授权时拒绝清理非空组织。
		a.workspaces.mu.Lock()
		p, plan, e := a.accountDeletionPlanLocked(ctx, User{}, id, false)
		a.workspaces.mu.Unlock()
		if e != nil {
			return e
		}
		if len(p.Blockers) > 0 {
			return httpError(409, strings.Join(p.Blockers, "；"))
		}
		m = plan
		m.Audit = auditEntry{Action: "user.delete", ResourceKind: "user", ResourceID: id, Before: map[string]any{"id": id, "username": p.Username, "counts": p.Counts}, Reason: "恢复旧版本中断的账号删除", RequestID: "purge-" + sessionKey(id)[:16]}
		if err = os.MkdirAll(filepath.Dir(a.purgeManifestPath(id)), 0700); err != nil {
			return err
		}
		if err = writeDistributionJSON(a.purgeManifestPath(id), m); err != nil {
			return err
		}
	} else if err != nil {
		return err
	} else if err = json.Unmarshal(raw, &m); err != nil {
		return err
	}
	if m.UserID != id || m.WorkspaceIDs == nil {
		return errors.New("账号删除恢复清单不匹配")
	}
	if err = a.collab.write(ctx, func(tx *sql.Tx) error {
		var n int
		if e := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM audit_events WHERE action='user.delete' AND resource_id=? AND request_id=?`, id, m.Audit.RequestID).Scan(&n); e != nil {
			return e
		}
		if n > 0 {
			return nil
		}
		return writeAudit(ctx, tx, a.now(), m.Audit)
	}); err != nil {
		return err
	}
	for _, image := range m.ImageIDs {
		if !aiImageID.MatchString(image) {
			return errors.New("图片编号无效")
		}
		if err = a.removeAccountFile("ai-images", image); err != nil {
			return err
		}
	}
	for _, artifact := range m.ArtifactIDs {
		if !artifactIDPattern.MatchString(artifact) {
			return errors.New("安装包编号无效")
		}
		for _, name := range []string{artifact, artifact + ".deleting"} {
			if err = a.removeAccountFile("uploads", name); err != nil {
				return err
			}
		}
	}
	for _, task := range m.TaskIDs {
		if !taskEventIDPattern.MatchString(task) {
			continue
		}
		if err = a.removeAccountFile(taskEventDir, task+".jsonl"); err != nil {
			return err
		}
	}
	o := a.oauthState()
	o.mu.Lock()
	if o.LoadErr != nil {
		o.mu.Unlock()
		return o.LoadErr
	}
	previous := o.Bindings
	o.Bindings = maps.Clone(previous)
	for key, v := range o.Bindings {
		if v.UserID == id {
			delete(o.Bindings, key)
		}
	}
	err = writeDistributionJSON(filepath.Join(a.store.dir, "oauth-bindings.json"), o.Bindings)
	if err != nil {
		o.Bindings = previous
	}
	for key, v := range o.Pending {
		if v.UserID == id {
			delete(o.Pending, key)
		}
	}
	o.mu.Unlock()
	if err != nil {
		return err
	}
	relays := a.relayState()
	relays.mu.Lock()
	for key, v := range relays.nodes {
		if v.OwnerUserID == id {
			cp := *v
			cp.OwnerUserID = ""
			cp.OwnerName = ""
			cp.Enabled = false
			cp.Draining = true
			cp.TokenHash = ""
			cp.PendingRewardSeconds = 0
			cp.Note = "原所有者账号已删除，节点已停用"
			relays.nodes[key] = &cp
		}
	}
	err = a.persistRelaysLocked(relays)
	relays.mu.Unlock()
	if err != nil {
		return err
	}
	// 先撤销节点所有权与令牌，再清积分，防止心跳在清理间隙重新产生奖励流水。
	if err = a.purgeAccountPoints(id); err != nil {
		return err
	}
	a.workspaces.mu.Lock()
	a.store.mu.Lock()
	previousState := a.store.state
	next := previousState
	next.Users = keepAccountData(next.Users, func(v User) bool { return v.ID != id })
	next.Subscriptions = maps.Clone(next.Subscriptions)
	delete(next.Subscriptions, id)
	next.AIConfigs = maps.Clone(next.AIConfigs)
	delete(next.AIConfigs, id)
	next.AIPreferences = maps.Clone(next.AIPreferences)
	delete(next.AIPreferences, id)
	next.AIMemorySettings = maps.Clone(next.AIMemorySettings)
	delete(next.AIMemorySettings, id)
	next.NoticeStates = maps.Clone(next.NoticeStates)
	delete(next.NoticeStates, id)
	next.AIImages = maps.Clone(next.AIImages)
	for key, v := range next.AIImages {
		if v.ActorID == id {
			delete(next.AIImages, key)
		}
	}
	next.AIMemories = keepAccountData(next.AIMemories, func(v AIMemory) bool { return v.ActorID != id })
	next.AIConversations = keepAccountData(next.AIConversations, func(v AIConversation) bool { return v.ActorID != id })
	next.AIRecords = keepAccountData(next.AIRecords, func(v AIRecord) bool { return v.ActorID != id })
	next.ServiceMounts = maps.Clone(next.ServiceMounts)
	next.BackupPolicies = maps.Clone(next.BackupPolicies)
	next.Discoveries = maps.Clone(next.Discoveries)
	next.SiteNotes = maps.Clone(next.SiteNotes)
	for _, v := range next.Servers {
		if m.WorkspaceIDs[v.WorkspaceID] {
			delete(next.ServiceMounts, v.ID)
			delete(next.BackupPolicies, v.ID)
			delete(next.Discoveries, v.ID)
			delete(next.SiteNotes, v.ID)
		}
	}
	next.Servers = keepAccountData(next.Servers, func(v Server) bool { return !m.WorkspaceIDs[v.WorkspaceID] })
	next.Databases = keepAccountData(next.Databases, func(v DatabaseConnection) bool { return !m.WorkspaceIDs[v.WorkspaceID] })
	next.Artifacts = keepAccountData(next.Artifacts, func(v Artifact) bool { return !m.WorkspaceIDs[v.WorkspaceID] })
	next.Tasks = keepAccountData(next.Tasks, func(v Task) bool { return !m.WorkspaceIDs[v.WorkspaceID] })
	next.Scripts = keepAccountData(next.Scripts, func(v RemoteScript) bool { return !m.WorkspaceIDs[v.WorkspaceID] })
	next.WorkspaceArtifactPolicies = maps.Clone(next.WorkspaceArtifactPolicies)
	for ws := range m.WorkspaceIDs {
		delete(next.WorkspaceArtifactPolicies, ws)
	}
	a.store.state = next
	if err = a.store.saveLocked(); err != nil {
		a.store.state = previousState
		a.store.mu.Unlock()
		a.workspaces.mu.Unlock()
		return err
	}
	oldWS := a.workspaces.data
	a.workspaces.data.Workspaces = keepAccountData(oldWS.Workspaces, func(v Workspace) bool { return !m.WorkspaceIDs[v.ID] })
	a.workspaces.data.Members = keepAccountData(oldWS.Members, func(v WorkspaceMember) bool { return v.UserID != id && !m.WorkspaceIDs[v.WorkspaceID] })
	a.workspaces.data.Invites = keepAccountData(oldWS.Invites, func(v WorkspaceInvite) bool { return v.CreatedBy != id && !m.WorkspaceIDs[v.WorkspaceID] })
	if err = a.saveWorkspacesLocked(); err != nil {
		a.workspaces.data = oldWS
		a.store.mu.Unlock()
		a.workspaces.mu.Unlock()
		return err
	}
	a.store.mu.Unlock()
	a.workspaces.mu.Unlock()
	err = a.collab.write(ctx, func(tx *sql.Tx) error {
		for _, q := range accountPurgeQueries {
			if _, e := tx.ExecContext(ctx, "DELETE "+q, id); e != nil {
				return e
			}
		}
		// 全局菜单和渠道授权属于共享配置，仅清除修改人或授权人引用。
		for _, q := range []string{`UPDATE menu_preferences SET updated_by='' WHERE updated_by=?`, `UPDATE notification_channel_grants SET granted_by='' WHERE granted_by=?`, `UPDATE project_members SET manager_id=NULL WHERE manager_id=?`, `DELETE FROM account_lifecycle WHERE user_id=?`} {
			if _, e := tx.ExecContext(ctx, q, id); e != nil {
				return e
			}
		}
		return bumpAuthzEpoch(ctx, tx)
	})
	if err != nil {
		return err
	}
	if err = os.Remove(a.purgeManifestPath(id)); err != nil && !os.IsNotExist(err) {
		return fmt.Errorf("删除已完成，清理恢复清单失败：%w", err)
	}
	return nil
}
