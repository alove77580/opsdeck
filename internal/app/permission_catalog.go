// 作者：Lethe；创建日期：2026-11-09。
package app

import (
	"context"
	"database/sql"
	"sort"
	"time"
)

// Permission 是代码注册的能力目录项，管理员只能勾选，不能新增不可执行的能力。
type Permission struct {
	Code     string   `json:"code"`               // 稳定能力编码
	Name     string   `json:"name"`               // 中文名称
	Group    string   `json:"group"`              // 所属分组，用于角色页面分区展示
	Kind     string   `json:"kind"`               // page 页面查看、action 操作
	Scope    string   `json:"scope"`              // 数据范围类型：server、database、project 或空（全局能力）
	Requires []string `json:"requires,omitempty"` // 勾选该操作时自动补齐的查看能力
}

// MenuItem 是代码注册的菜单，可见性由 Perm 决定，名称、顺序与显示由菜单偏好调整。
type MenuItem struct {
	Code      string `json:"code"`      // 稳定菜单编码，同时作为前端页面标识
	Workspace string `json:"workspace"` // 所属顶部工作区
	Label     string `json:"label"`     // 显示名称（已应用偏好）
	Icon      string `json:"icon"`      // 图标名称
	Perm      string `json:"perm"`      // 访问该页面所需能力
	Order     int    `json:"order"`     // 排序（已应用偏好）
	Group     string `json:"group"`     // 侧栏分组名称
	Enabled   bool   `json:"enabled"`   // 管理员是否设置为显示
}

// NavigationWorkspace 是顶部导航分组，无任何可访问子页面时不展示。
type NavigationWorkspace struct {
	Code  string `json:"code"`  // 工作区编码
	Label string `json:"label"` // 显示名称
	Icon  string `json:"icon"`  // 图标名称
}

var workspaceCatalog = []NavigationWorkspace{
	{Code: "release", Label: "发布运维", Icon: "box"},
	{Code: "servers", Label: "服务器", Icon: "server"},
	{Code: "database", Label: "数据库", Icon: "database"},
	{Code: "terminal", Label: "SSH 终端", Icon: "terminal"},
	{Code: "projects", Label: "项目进度", Icon: "grid"},
	{Code: "system", Label: "系统管理", Icon: "settings"},
}

var menuCatalog = []MenuItem{
	{Code: "overview", Workspace: "release", Label: "发布概览", Icon: "home", Perm: "server.view", Order: 10, Group: "资源"},
	{Code: "architecture", Workspace: "release", Label: "架构沙盘", Icon: "topology", Perm: "server.view", Order: 20, Group: "资源"},
	{Code: "sites", Workspace: "release", Label: "网站管理", Icon: "globe", Perm: "site.view", Order: 30, Group: "资源"},
	{Code: "containers", Workspace: "release", Label: "容器与镜像", Icon: "box", Perm: "container.view", Order: 40, Group: "资源"},
	{Code: "database-releases", Workspace: "release", Label: "数据库定时发布", Icon: "database", Perm: "database.release", Order: 45, Group: "资源"},
	{Code: "scripts", Workspace: "release", Label: "脚本管理", Icon: "script", Perm: "script.view", Order: 50, Group: "资源"},
	{Code: "artifacts", Workspace: "release", Label: "安装包", Icon: "package", Perm: "artifact.view", Order: 60, Group: "发布"},
	{Code: "backups", Workspace: "release", Label: "备份管理", Icon: "archive", Perm: "backup.view", Order: 70, Group: "发布"},
	{Code: "history", Workspace: "release", Label: "发布记录", Icon: "history", Perm: "task.view", Order: 80, Group: "发布"},
	{Code: "servers", Workspace: "servers", Label: "服务器列表", Icon: "server", Perm: "server.view", Order: 10, Group: "服务器"},
	{Code: "database", Workspace: "database", Label: "数据库工作台", Icon: "database", Perm: "database.view", Order: 10, Group: "数据库"},
	{Code: "terminal", Workspace: "terminal", Label: "SSH 终端", Icon: "terminal", Perm: "terminal.connect", Order: 10, Group: "终端"},
	{Code: "projects", Workspace: "projects", Label: "项目总览", Icon: "grid", Perm: "project.view", Order: 10, Group: "项目"},
	{Code: "my-work", Workspace: "projects", Label: "我的工作", Icon: "user", Perm: "work.view", Order: 20, Group: "工作"},
	{Code: "team-work", Workspace: "projects", Label: "团队工作", Icon: "list", Perm: "work.view", Order: 30, Group: "工作"},
	{Code: "approvals", Workspace: "projects", Label: "审批中心", Icon: "check", Perm: "work.view", Order: 40, Group: "工作"},
	{Code: "documents", Workspace: "projects", Label: "文档中心", Icon: "book", Perm: "document.view", Order: 50, Group: "文档"},
	{Code: "users", Workspace: "system", Label: "用户管理", Icon: "user", Perm: "system.users.view", Order: 10, Group: "账号"},
	{Code: "roles", Workspace: "system", Label: "角色权限", Icon: "shield", Perm: "system.roles.view", Order: 20, Group: "账号"},
	{Code: "relations", Workspace: "system", Label: "汇报关系", Icon: "link", Perm: "system.relations.view", Order: 30, Group: "账号"},
	{Code: "notifications", Workspace: "system", Label: "通知配置", Icon: "bell", Perm: "notification.manage", Order: 40, Group: "系统"},
	{Code: "ai", Workspace: "system", Label: "AI 配置", Icon: "cpu", Perm: "ai.use", Order: 50, Group: "系统"},
	{Code: "audit", Workspace: "system", Label: "操作日志", Icon: "history", Perm: "system.audit.view", Order: 60, Group: "系统"},
}

func p(code, name, group, kind, scope string, requires ...string) Permission {
	return Permission{Code: code, Name: name, Group: group, Kind: kind, Scope: scope, Requires: requires}
}

// permissionCatalog 为全部能力目录；运维能力依据实际接口行为划分，SQL 与脚本按业务判定读写。
var permissionCatalog = []Permission{
	p("system.users.view", "用户查看", "系统管理", "page", ""),
	p("system.users.manage", "用户维护（创建、编辑、停用、删除）", "系统管理", "action", "", "system.users.view"),
	p("system.roles.view", "角色查看", "系统管理", "page", ""),
	p("system.roles.manage", "角色维护与菜单配置", "系统管理", "action", "", "system.roles.view"),
	p("system.roles.assign", "为用户分配角色", "系统管理", "action", "", "system.roles.view", "system.users.view"),
	p("system.superadmin.assign", "超级管理员身份分配与撤销", "系统管理", "action", "", "system.roles.view", "system.users.view"),
	p("system.relations.view", "汇报关系查看", "系统管理", "page", ""),
	p("system.relations.manage", "汇报关系维护与审批移交", "系统管理", "action", "", "system.relations.view"),
	p("system.audit.view", "审计日志查看", "系统管理", "page", ""),
	p("notification.manage", "通知渠道、渠道授权与发送记录管理", "系统管理", "page", ""),
	p("ai.use", "AI 助手、个人模型配置与记忆", "AI", "page", ""),
	p("ai.manage", "AI 全员记录查看与记忆管理", "AI", "action", "", "ai.use"),

	p("server.view", "服务器查看与只读资源发现", "服务器", "page", "server"),
	p("server.manage", "服务器连接配置", "服务器", "action", "server", "server.view"),
	p("server.env.install", "服务器运行环境安装与修复", "服务器", "action", "server", "server.view"),
	p("server.test", "服务器连接测试", "服务器", "action", "server", "server.view"),
	p("site.view", "网站查看", "网站", "page", "server", "server.view"),
	p("site.note", "网站备注维护", "网站", "action", "server", "site.view"),
	p("site.release", "网站发布", "网站", "action", "server", "site.view", "artifact.view"),
	p("container.view", "容器、镜像与日志查看", "容器", "page", "server", "server.view"),
	p("container.control", "容器启动、重启、停止", "容器", "action", "server", "container.view"),
	p("container.cleanup", "Docker 镜像、停止容器及闲置资源清理", "容器", "action", "server", "container.view"),
	p("container.release", "容器 JAR 发布、批量与 Compose 发布", "容器", "action", "server", "container.view", "artifact.view"),
	p("container.mounts.manage", "容器目录映射维护", "容器", "action", "server", "container.view"),
	p("script.view", "脚本查看与读取", "脚本", "page", "server", "server.view"),
	p("script.save", "脚本绑定与内容保存", "脚本", "action", "server", "script.view"),
	p("script.execute", "脚本执行", "脚本", "action", "server", "script.view"),
	p("artifact.view", "安装包查看", "安装包", "page", ""),
	p("artifact.upload", "安装包上传", "安装包", "action", "", "artifact.view"),
	p("artifact.delete", "安装包删除、清理与保留策略", "安装包", "action", "", "artifact.view"),
	p("backup.view", "备份查看", "备份", "page", "server", "server.view"),
	p("backup.restore", "发布恢复（应用回滚、数据库恢复）", "备份", "action", "server", "backup.view", "task.view"),
	p("backup.delete", "备份删除、清理与策略", "备份", "action", "server", "backup.view"),
	p("task.view", "发布记录查看与远端只读核对", "发布记录", "page", "server", "server.view"),
	p("task.resolve", "中断任务人工核对结案", "发布记录", "action", "server", "task.view"),
	p("terminal.connect", "SSH 交互终端", "SSH 终端", "page", "server", "server.view"),
	p("terminal.files.view", "终端文件查看与下载", "SSH 终端", "action", "server", "terminal.connect"),
	p("terminal.files.write", "终端文件上传、修改与删除", "SSH 终端", "action", "server", "terminal.files.view"),
	p("database.view", "数据库连接查看", "数据库", "page", "database"),
	p("database.manage", "数据库连接新增、修改、删除", "数据库", "action", "database", "database.view"),
	p("database.metadata", "数据库元数据查看与连接测试", "数据库", "action", "database", "database.view"),
	p("database.query", "数据库数据浏览与预览", "数据库", "action", "database", "database.metadata"),
	p("database.write", "SQL 执行、数据写入与 DDL", "数据库", "action", "database", "database.query"),
	p("database.release", "数据库联动与独立定时发布", "数据库", "action", "database"),

	p("project.view", "项目查看", "项目", "page", "project"),
	p("document.view", "共享文档中心查看（整个文档目录）", "文档", "page", ""),
	p("project.create", "项目创建", "项目", "action", "", "project.view"),
	p("project.edit", "项目编辑", "项目", "action", "project", "project.view"),
	p("project.members.manage", "项目成员及项目内关系维护、审批移交", "项目", "action", "project", "project.view"),
	p("project.progress.adjust", "项目进度人工纠正", "项目", "action", "project", "project.view"),
	p("project.close", "项目结项", "项目", "action", "project", "project.view"),
	p("project.archive", "项目归档", "项目", "action", "project", "project.view"),
	p("project.reopen", "项目重新打开", "项目", "action", "project", "project.view"),
	p("work.view", "工作项查看", "工作项", "page", "project", "project.view"),
	p("work.create", "工作项创建", "工作项", "action", "project", "work.view"),
	p("work.edit", "工作项编辑", "工作项", "action", "project", "work.view"),
	p("work.assign", "工作项分配与转交", "工作项", "action", "project", "work.view"),
	p("work.transition", "工作项普通状态变更", "工作项", "action", "project", "work.view"),
	p("work.complete", "提交完成并填写贡献", "工作项", "action", "project", "work.view"),
	p("work.accept", "验收通过或退回", "工作项", "action", "project", "work.view"),
	p("work.reopen", "重新打开工作项", "工作项", "action", "project", "work.view"),
	p("work.cancel", "取消与恢复工作项", "工作项", "action", "project", "work.view"),
	p("work.deadline.request", "申请截止时间调整", "工作项", "action", "project", "work.view"),
	p("work.deadline.approve", "审批改期申请", "工作项", "action", "project", "work.view"),
	p("work.deadline.override", "管理员例外改期", "工作项", "action", "project", "work.view"),
	p("work.comment", "评论", "工作项", "action", "project", "work.view"),
	p("work.attachment", "附件上传与移除", "工作项", "action", "project", "work.view"),
	p("work.types.manage", "工作项类型维护", "工作项", "action", "", "work.view"),
}

var permissionIndex = func() map[string]Permission {
	out := map[string]Permission{}
	for _, item := range permissionCatalog {
		out[item.Code] = item
	}
	return out
}()

// expandPermissions 为选中的操作补齐必要的查看能力，返回完整集合与自动补齐的编码。
func expandPermissions(codes []string) ([]string, []string, bool) {
	set := map[string]bool{}
	for _, code := range codes {
		if _, ok := permissionIndex[code]; !ok {
			return nil, nil, false
		}
		set[code] = true
	}
	added := []string{}
	changed := true
	for changed {
		changed = false
		for code := range set {
			for _, need := range permissionIndex[code].Requires {
				if !set[need] {
					set[need] = true
					added = append(added, need)
					changed = true
				}
			}
		}
	}
	out := make([]string, 0, len(set))
	for code := range set {
		out = append(out, code)
	}
	sort.Strings(out)
	sort.Strings(added)
	return out, added, true
}

// builtinRole 描述首次初始化时创建的预置角色；创建后由管理员维护，不在启动时重建覆盖。
type builtinRole struct {
	ID, Code, Name, Description, Kind string
	Perms                             []string
	Scopes                            []roleScope
}

var opsPermissions = []string{
	"server.view", "server.test", "site.view", "site.note", "site.release", "container.view", "container.control", "container.release",
	"script.view", "script.save", "script.execute", "artifact.view", "artifact.upload", "backup.view", "backup.restore", "task.view", "task.resolve",
	"terminal.connect", "terminal.files.view", "terminal.files.write", "database.release", "ai.use",
}

var builtinRoles = []builtinRole{
	{ID: "role-super-admin", Code: "super_admin", Name: "超级管理员", Kind: "super", Description: "系统保留身份，拥有全部能力与资源；仍受禁止自审、最后一名管理员等业务约束"},
	{ID: "role-ops", Code: "ops", Name: "运维人员", Kind: "builtin", Description: "发布运维能力，默认授权全部服务器与数据库连接",
		Perms:  append(append([]string{}, opsPermissions...), "database.view", "database.metadata", "database.query"),
		Scopes: []roleScope{{ResourceKind: "server", Selector: "all"}, {ResourceKind: "database", Selector: "all"}}},
	{ID: "role-project-lead", Code: "project_lead", Name: "项目负责人", Kind: "builtin", Description: "管理自己负责项目的全部工作项与成员，审批授权范围内的申请",
		Perms: []string{"project.view", "project.create", "project.edit", "project.members.manage", "project.progress.adjust", "project.close", "project.archive",
			"work.view", "work.create", "work.edit", "work.assign", "work.transition", "work.complete", "work.accept", "work.reopen", "work.cancel",
			"work.deadline.request", "work.deadline.approve", "work.comment", "work.attachment"},
		Scopes: []roleScope{{ResourceKind: "project", Selector: "owned", ItemScope: "all"}}},
	{ID: "role-developer", Code: "developer", Name: "研发人员", Kind: "builtin", Description: "访问参与的项目及本人负责的工作项",
		Perms:  []string{"project.view", "work.view", "work.create", "work.edit", "work.transition", "work.complete", "work.deadline.request", "work.comment", "work.attachment"},
		Scopes: []roleScope{{ResourceKind: "project", Selector: "joined", ItemScope: "self"}}},
	{ID: "role-observer", Code: "observer", Name: "观察者", Kind: "builtin", Description: "只读查看参与项目的数据",
		Perms:  []string{"project.view", "work.view"},
		Scopes: []roleScope{{ResourceKind: "project", Selector: "joined", ItemScope: "all"}}},
	{ID: "role-legacy-operator", Code: "legacy_operator", Name: "兼容发布操作员", Kind: "legacy", Description: "由旧 operator 迁移，保留原有运维操作能力，不含系统管理与项目审批",
		Perms:  opsPermissions,
		Scopes: []roleScope{{ResourceKind: "server", Selector: "all"}, {ResourceKind: "database", Selector: "all"}}},
	{ID: "role-legacy-viewer", Code: "legacy_viewer", Name: "兼容只读账号", Kind: "legacy", Description: "由旧 viewer 迁移，保留原有可查看资源，不含写入",
		Perms:  []string{"server.view", "server.test", "site.view", "container.view", "artifact.view", "backup.view", "task.view", "ai.use"},
		Scopes: []roleScope{{ResourceKind: "server", Selector: "all"}, {ResourceKind: "database", Selector: "all"}}},
}

// legacyRoleMapping 旧三种角色到新角色的映射；未知角色不授予任何角色。
var legacyRoleMapping = map[string]string{"admin": "role-super-admin", "operator": "role-legacy-operator", "viewer": "role-legacy-viewer"}

// ensureBuiltinRoles 仅在角色编码不存在时创建预置角色及默认授权，不覆盖管理员之后的修改。
func ensureBuiltinRoles(ctx context.Context, tx *sql.Tx, now time.Time) error {
	for _, role := range builtinRoles {
		var exists int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM roles WHERE code = ?`, role.Code).Scan(&exists); err != nil {
			return err
		}
		if exists > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO roles(id, code, name, description, enabled, system_kind, created_at, updated_at) VALUES(?,?,?,?,1,?,?,?)`,
			role.ID, role.Code, role.Name, role.Description, role.Kind, ms(now), ms(now)); err != nil {
			return err
		}
		for _, code := range role.Perms {
			if _, err := tx.ExecContext(ctx, `INSERT INTO role_permissions(role_id, permission_code) VALUES(?,?)`, role.ID, code); err != nil {
				return err
			}
		}
		for _, scope := range role.Scopes {
			if _, err := tx.ExecContext(ctx, `INSERT INTO role_scopes(id, role_id, resource_kind, selector, item_scope, resource_id) VALUES(?,?,?,?,?,?)`,
				newID(), role.ID, scope.ResourceKind, scope.Selector, nullString(scope.ItemScope), nullString(scope.ResourceID)); err != nil {
				return err
			}
		}
	}
	return nil
}

// importLegacyAccountsTx 以用户 ID 幂等导入旧账号：已存在生命周期记录的账号不再按旧角色重建授权。
func importLegacyAccountsTx(ctx context.Context, tx *sql.Tx, users []User, now time.Time) (int, error) {
	imported := 0
	for _, u := range users {
		var exists int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM account_lifecycle WHERE user_id = ?`, u.ID).Scan(&exists); err != nil {
			return imported, err
		}
		if exists > 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO account_lifecycle(user_id, state, permission_version, display_name, legacy_role, updated_at) VALUES(?, 'active', 1, ?, ?, ?)`,
			u.ID, userDisplay(u), u.Role, ms(now)); err != nil {
			return imported, err
		}
		if roleID, ok := legacyRoleMapping[u.Role]; ok {
			if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO user_roles(user_id, role_id, assigned_by, assigned_at) VALUES(?,?, 'migration', ?)`, u.ID, roleID, ms(now)); err != nil {
				return imported, err
			}
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO audit_events(id, actor_id, actor_name, action, resource_kind, resource_id, after, reason, occurred_at) VALUES(?, 'system', '系统迁移', 'account.migrate', 'user', ?, ?, '旧角色一次性迁移', ?)`,
			newID(), u.ID, jsonText(map[string]string{"legacyRole": u.Role, "mappedRole": legacyRoleMapping[u.Role]}), ms(now)); err != nil {
			return imported, err
		}
		imported++
	}
	if imported > 0 {
		if err := bumpAuthzEpoch(ctx, tx); err != nil {
			return imported, err
		}
	}
	return imported, nil
}
