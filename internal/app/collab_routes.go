// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"database/sql"
	"log"
	"net/http"
)

// initCollaboration 预置角色并以用户 ID 幂等导入旧账号，再恢复未完成的跨存储账号操作。
func (a *App) initCollaboration() error {
	ctx := context.Background()
	a.store.mu.Lock()
	users := append([]User(nil), a.store.state.Users...)
	a.store.mu.Unlock()
	var imported int
	err := a.collab.write(ctx, func(tx *sql.Tx) error {
		if e := ensureBuiltinRoles(ctx, tx, a.now()); e != nil {
			return e
		}
		var e error
		imported, e = importLegacyAccountsTx(ctx, tx, users, a.now())
		return e
	})
	if err != nil {
		return err
	}
	if imported > 0 {
		log.Printf("已将 %d 个旧账号导入新的角色授权体系", imported)
	}
	return a.recoverAccountOperations()
}

// Close 关闭协作数据库连接；服务退出或测试清理时调用。
func (a *App) Close() error {
	if a.collab == nil {
		return nil
	}
	return a.collab.close()
}

// importLegacyAccount 为启动后才写入旧存储的账号补齐生命周期与角色（仅用于测试与兼容导入）。
func (a *App) importLegacyAccount(u User) error {
	return a.collab.write(context.Background(), func(tx *sql.Tx) error {
		_, err := importLegacyAccountsTx(context.Background(), tx, []User{u}, a.now())
		return err
	})
}

// userCan 供后台任务判断账号当前是否有效且具备能力。
func (a *App) userCan(ctx context.Context, userID, perm string) bool {
	if a.accountState(ctx, userID) != "active" {
		return false
	}
	z, err := a.loadAuthz(ctx, userID)
	return err == nil && z.has(perm)
}

// userCanServer 供排队任务执行前复核账号对服务器的能力。
func (a *App) userCanServer(ctx context.Context, userID, perm, serverID string) bool {
	return a.stillAuthorized(ctx, userID, perm, serverID)
}

// registerCollaboration 注册角色授权、项目进度、审批、通知与工作台接口。
func (a *App) registerCollaboration(m *http.ServeMux) {
	rt := func(pattern, perm string, h http.HandlerFunc) { a.route(m, pattern, perm, h) }
	// 授权与系统
	rt("GET /api/me/authorization", "", a.myAuthorization)
	rt("POST /api/me/password", "", a.changeOwnPassword)
	rt("GET /api/permission-catalog", "system.roles.view", a.permissionCatalogHTTP)
	rt("GET /api/roles", "", a.listRoles)
	rt("POST /api/roles", "system.roles.manage", a.createRole)
	rt("GET /api/roles/{id}", "system.roles.view", a.getRole)
	rt("PUT /api/roles/{id}", "system.roles.manage", a.updateRole)
	rt("PUT /api/roles/{id}/permissions", "system.roles.manage", a.saveRolePermissions)
	rt("PUT /api/menu-preferences", "system.roles.manage", a.saveMenuPreferences)
	rt("PUT /api/users/{id}/roles", "", a.assignUserRoles)
	rt("POST /api/users/{id}/disable", "system.users.manage", a.disableUser)
	rt("POST /api/users/{id}/enable", "system.users.manage", a.enableUser)
	rt("GET /api/user-options", "", a.listUserOptions)
	rt("GET /api/reporting-relations", "system.relations.view", a.listReportingRelations)
	rt("PUT /api/reporting-relations", "system.relations.manage", a.saveReportingRelation)
	rt("GET /api/audit-events", "system.audit.view", a.listAuditEvents)
	rt("GET /api/work-types", "work.view", a.listWorkTypes)
	rt("POST /api/work-types", "work.types.manage", a.saveWorkType)
	rt("PUT /api/work-types/{id}", "work.types.manage", a.saveWorkType)
	// 项目与工作项
	rt("GET /api/documents", "document.view", a.listDocuments)
	rt("GET /api/documents/content", "document.view", a.readDocument)
	rt("GET /api/documents/asset", "document.view", a.documentAsset)
	rt("GET /api/projects", "project.view", a.listProjects)
	rt("POST /api/projects", "project.create", a.createProject)
	rt("GET /api/projects/{id}", "project.view", a.getProject)
	rt("PATCH /api/projects/{id}", "project.edit", a.patchProject)
	rt("GET /api/projects/{id}/members", "project.view", a.getProjectMembers)
	rt("PUT /api/projects/{id}/members", "project.members.manage", a.saveProjectMembers)
	rt("GET /api/projects/{id}/handovers", "project.members.manage", a.getProjectHandovers)
	rt("POST /api/projects/{id}/progress-adjustments", "project.progress.adjust", a.adjustProgress)
	rt("GET /api/projects/{id}/progress-entries", "project.view", a.listProgressEntries)
	rt("GET /api/projects/{id}/progress-check", "project.view", a.progressCheck)
	rt("POST /api/projects/{id}/close", "project.close", a.closeProject)
	rt("POST /api/projects/{id}/archive", "project.archive", a.archiveProject)
	rt("POST /api/projects/{id}/reopen", "project.reopen", a.reopenProject)
	rt("GET /api/projects/{id}/work-items", "work.view", a.listWorkItems)
	rt("GET /api/projects/{id}/work-project-names", "work.view", a.listWorkProjectNames)
	rt("POST /api/projects/{id}/work-items", "work.create", a.createWorkItem)
	rt("GET /api/work-items/{id}", "work.view", a.getWorkItem)
	rt("PATCH /api/work-items/{id}", "work.edit", a.patchWorkItem)
	rt("PUT /api/work-items/{id}/collaborators", "work.edit", a.setCollaborators)
	rt("POST /api/work-items/{id}/assign", "work.assign", a.assignWork)
	rt("POST /api/work-items/{id}/transition", "work.transition", a.transitionWork)
	rt("POST /api/work-items/{id}/complete", "work.complete", a.completeWork)
	rt("POST /api/work-items/{id}/reopen", "work.reopen", a.reopenWork)
	rt("POST /api/work-items/{id}/cancel", "work.cancel", a.cancelWork)
	rt("POST /api/work-items/{id}/restore", "work.cancel", a.restoreWork)
	rt("POST /api/work-items/{id}/copy", "work.create", a.copyWorkItem)
	rt("POST /api/work-items/{id}/approver-transfer", "", a.transferWorkApprover)
	rt("POST /api/work-items/{id}/deadline-requests", "work.deadline.request", a.requestDeadlineChange)
	rt("POST /api/work-items/{id}/deadline-override", "work.deadline.override", a.overrideDeadline)
	rt("GET /api/work-items/{id}/deadline-history", "work.view", a.deadlineHistory)
	rt("GET /api/work-items/{id}/comments", "work.view", a.listComments)
	rt("POST /api/work-items/{id}/comments", "work.comment", a.createComment)
	rt("GET /api/work-items/{id}/attachments", "work.view", a.listAttachments)
	rt("POST /api/work-items/{id}/attachments", "work.attachment", a.uploadAttachment)
	rt("GET /api/work-attachments/{id}", "work.view", a.downloadAttachment)
	rt("GET /api/work-attachments/{id}/preview", "work.view", a.previewAttachment)
	rt("DELETE /api/work-attachments/{id}", "work.attachment", a.removeAttachment)
	rt("GET /api/work-items/{id}/timeline", "work.view", a.workTimeline)
	// 审批、通知与工作台
	rt("GET /api/approvals", "work.view", a.listApprovals)
	rt("POST /api/deadline-requests/{id}/decision", "work.deadline.approve", a.decideDeadline)
	rt("POST /api/deadline-requests/{id}/withdraw", "", a.withdrawDeadline)
	rt("POST /api/deadline-requests/{id}/transfer", "", a.transferDeadline)
	rt("POST /api/work-acceptances/{id}/decision", "work.accept", a.decideAcceptance)
	rt("POST /api/work-acceptances/{id}/withdraw", "work.complete", a.withdrawAcceptance)
	rt("POST /api/work-acceptances/{id}/transfer", "", a.transferAcceptance)
	rt("GET /api/work-dashboard", "work.view", a.workDashboard)
	rt("GET /api/me/notification-bindings", "", a.getMyBindings)
	rt("PUT /api/me/notification-bindings", "", a.saveMyBindings)
	rt("GET /api/notification-channel-grants", "notification.manage", a.listChannelGrants)
	rt("PUT /api/notification-channel-grants", "notification.manage", a.saveChannelGrants)
	rt("GET /api/notification-deliveries", "notification.manage", a.listDeliveries)
	rt("POST /api/notification-deliveries/{id}/retry", "notification.manage", a.retryDelivery)
}
