// 作者：Lethe；创建日期：2026-11-09。
package app

// collabMigrations 返回协作数据库全部迁移。SQLite 不支持字段 COMMENT，
// 每个字段的中文说明以邻接 SQL 注释记录；时间字段均为 UTC 毫秒时间戳，进度字段单位为 bp（1 bp = 0.01 个百分点）。
// 已发布的迁移内容不可修改，只能追加新版本。
func collabMigrations() []collabMigration {
	return []collabMigration{{Version: 1, SQL: collabSchemaV1}, {Version: 2, SQL: collabSchemaV2}, {Version: 3, SQL: collabSchemaV3}, {Version: 4, SQL: collabSchemaV4}, {Version: 5, SQL: collabSchemaV5}}
}

const collabSchemaV1 = `
-- 通用键值元数据，例如全局权限版本 authz_epoch
CREATE TABLE collab_meta(
	key TEXT PRIMARY KEY, -- 元数据键
	value TEXT NOT NULL -- 元数据值
);

-- 账号生命周期，所有鉴权均检查该状态；user_id 关联 state.json 中的旧用户编号（跨存储，无法建立外键）
CREATE TABLE account_lifecycle(
	user_id TEXT PRIMARY KEY, -- 旧用户 ID
	state TEXT NOT NULL CHECK(state IN ('pending','active','disabling','disabled','deleting','deleted','failed')), -- 有效/停用中/已停用/删除中/已删除/创建中/创建失败
	permission_version INTEGER NOT NULL DEFAULT 1, -- 账号自身权限版本，角色绑定或状态变化时递增
	operation_id TEXT, -- 未完成的跨存储操作编号，用于启动恢复
	operation TEXT, -- 未完成操作类型：create 创建、delete 删除
	display_name TEXT NOT NULL DEFAULT '', -- 姓名或用户名快照，账号删除后历史仍可展示
	legacy_role TEXT NOT NULL DEFAULT '', -- 迁移时读取的旧角色，仅用于审计追溯，不参与鉴权
	updated_at INTEGER NOT NULL -- 修改时间
);

-- 角色定义；角色编码创建后不可修改
CREATE TABLE roles(
	id TEXT PRIMARY KEY, -- 角色编号
	code TEXT NOT NULL UNIQUE, -- 唯一角色编码
	name TEXT NOT NULL, -- 角色名称
	description TEXT NOT NULL DEFAULT '', -- 角色说明
	enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), -- 是否启用
	system_kind TEXT NOT NULL CHECK(system_kind IN ('super','builtin','legacy','custom')), -- super 超级管理员、builtin 预置、legacy 旧角色兼容、custom 普通角色
	created_at INTEGER NOT NULL, -- 创建时间
	updated_at INTEGER NOT NULL, -- 修改时间
	created_by TEXT NOT NULL DEFAULT '', -- 创建用户 ID，系统预置为空
	version INTEGER NOT NULL DEFAULT 1 -- 乐观锁版本
);

-- 角色绑定的操作能力，编码必须已在代码能力目录注册
CREATE TABLE role_permissions(
	role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE RESTRICT, -- 角色 ID
	permission_code TEXT NOT NULL, -- 已注册能力编码
	PRIMARY KEY(role_id, permission_code)
);

-- 角色数据授权；能力只在同一角色的数据范围内生效，不同角色记录不得拼接扩大范围
CREATE TABLE role_scopes(
	id TEXT PRIMARY KEY, -- 授权记录编号
	role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE RESTRICT, -- 所属角色
	resource_kind TEXT NOT NULL CHECK(resource_kind IN ('project','server','database')), -- 资源类型：项目/服务器/数据库连接
	selector TEXT NOT NULL CHECK(selector IN ('specified','joined','owned','all')), -- 指定/参与/负责/全部
	item_scope TEXT CHECK(item_scope IS NULL OR item_scope IN ('self','self_and_subordinates','all')), -- 项目内工作项范围：本人/本人及下级/全部，非项目为空
	resource_id TEXT -- 指定资源 ID，非指定范围为空
);
CREATE INDEX idx_role_scopes_role ON role_scopes(role_id);

-- 用户与角色绑定
CREATE TABLE user_roles(
	user_id TEXT NOT NULL, -- 用户 ID
	role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE RESTRICT, -- 角色 ID
	assigned_by TEXT NOT NULL DEFAULT '', -- 授权人 ID，迁移导入为 migration
	assigned_at INTEGER NOT NULL, -- 授权时间
	PRIMARY KEY(user_id, role_id)
);
CREATE INDEX idx_user_roles_role ON user_roles(role_id);

-- 菜单显示偏好，只能调整已注册菜单的名称、顺序与显示，不保存任何可执行路径
CREATE TABLE menu_preferences(
	menu_code TEXT PRIMARY KEY, -- 注册菜单编码
	display_name TEXT NOT NULL DEFAULT '', -- 自定义显示名称，空值使用默认名称
	sort_order INTEGER NOT NULL DEFAULT 0, -- 排序
	enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), -- 是否显示
	updated_by TEXT NOT NULL DEFAULT '', -- 修改人
	updated_at INTEGER NOT NULL -- 修改时间
);

-- 全局汇报关系：每个用户最多一个直属上级
CREATE TABLE reporting_relations(
	user_id TEXT PRIMARY KEY, -- 下级用户 ID
	manager_id TEXT NOT NULL, -- 直属上级用户 ID
	changed_by TEXT NOT NULL, -- 修改人
	updated_at INTEGER NOT NULL, -- 修改时间
	CHECK(user_id <> manager_id)
);
CREATE INDEX idx_reporting_manager ON reporting_relations(manager_id);

-- 工作项类型
CREATE TABLE work_types(
	id TEXT PRIMARY KEY, -- 类型编号
	code TEXT NOT NULL UNIQUE, -- 唯一类型编码
	name TEXT NOT NULL, -- 类型名称
	enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), -- 是否可在新建时选用
	sort_order INTEGER NOT NULL DEFAULT 0, -- 排序
	created_at INTEGER NOT NULL, -- 创建时间
	updated_at INTEGER NOT NULL, -- 修改时间
	created_by TEXT NOT NULL DEFAULT '', -- 创建用户 ID
	version INTEGER NOT NULL DEFAULT 1 -- 乐观锁版本
);

-- 项目
CREATE TABLE projects(
	id TEXT PRIMARY KEY, -- 项目编号
	code TEXT NOT NULL UNIQUE, -- 唯一项目编码
	name TEXT NOT NULL, -- 项目名称
	description TEXT NOT NULL DEFAULT '', -- 项目简介
	owner_id TEXT NOT NULL, -- 负责人用户 ID
	owner_name TEXT NOT NULL DEFAULT '', -- 负责人姓名快照
	fallback_approver_id TEXT, -- 兜底审批人用户 ID，可空
	start_date TEXT, -- 计划开始日期（项目时区 YYYY-MM-DD），可空
	end_date TEXT NOT NULL, -- 计划结束日期（项目时区 YYYY-MM-DD）
	timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai', -- 项目时区
	initial_bp INTEGER NOT NULL CHECK(initial_bp BETWEEN 0 AND 10000), -- 初始进度，创建后不可普通编辑
	current_bp INTEGER NOT NULL CHECK(current_bp BETWEEN 0 AND 10000), -- 当前进度 = 初始 + 有效贡献 + 人工调整
	status TEXT NOT NULL CHECK(status IN ('not_started','in_progress','paused','pending_close','closed')), -- 未开始/进行中/暂停/待结项/已结项
	archived_at INTEGER, -- 归档时间，非空表示只读
	acceptance_enabled INTEGER NOT NULL DEFAULT 0 CHECK(acceptance_enabled IN (0,1)), -- 新建工作项默认是否需要验收
	reminder_policy TEXT NOT NULL, -- 版本化提醒规则 JSON
	next_work_number INTEGER NOT NULL DEFAULT 1, -- 下一个工作项序号，在事务内分配
	created_at INTEGER NOT NULL, -- 创建时间
	updated_at INTEGER NOT NULL, -- 修改时间
	created_by TEXT NOT NULL, -- 创建用户 ID
	created_by_name TEXT NOT NULL DEFAULT '', -- 创建人姓名快照
	version INTEGER NOT NULL DEFAULT 1 -- 乐观锁版本
);
CREATE INDEX idx_projects_owner ON projects(owner_id);

-- 项目成员；成员身份不代替系统能力授权
CREATE TABLE project_members(
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT, -- 项目 ID
	user_id TEXT NOT NULL, -- 成员用户 ID
	member_kind TEXT NOT NULL CHECK(member_kind IN ('owner','developer','observer')), -- 负责人/研发/观察成员
	manager_id TEXT, -- 项目内上级，可空；覆盖全局直属上级
	display_name TEXT NOT NULL DEFAULT '', -- 成员姓名快照
	joined_at INTEGER NOT NULL, -- 加入时间
	left_at INTEGER, -- 退出时间，非空表示已退出
	PRIMARY KEY(project_id, user_id),
	CHECK(manager_id IS NULL OR manager_id <> user_id)
);
CREATE INDEX idx_project_members_user ON project_members(user_id);
CREATE INDEX idx_project_members_manager ON project_members(project_id, manager_id);

-- 工作项（与发布执行 Task 完全独立）
CREATE TABLE work_items(
	id TEXT PRIMARY KEY, -- 全局 ID
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT, -- 所属项目
	number INTEGER NOT NULL, -- 项目内序号，显示为 项目编码-0001
	title TEXT NOT NULL, -- 标题，最多 200 字
	description TEXT NOT NULL DEFAULT '', -- 描述，最多 20000 字
	type_id TEXT NOT NULL REFERENCES work_types(id) ON DELETE RESTRICT, -- 类型
	priority TEXT NOT NULL CHECK(priority IN ('urgent','high','normal','low')), -- 紧急/高/普通/低
	assignee_id TEXT NOT NULL, -- 主要负责人
	assignee_name TEXT NOT NULL DEFAULT '', -- 负责人姓名快照
	approver_id TEXT, -- 有效审批人快照，可空；为空表示待配置
	approver_name TEXT NOT NULL DEFAULT '', -- 审批人姓名快照
	deadline_at INTEGER NOT NULL, -- 截止时间
	deadline_version INTEGER NOT NULL DEFAULT 1, -- 截止版本，改期后递增，旧提醒作废
	status TEXT NOT NULL CHECK(status IN ('todo','in_progress','blocked','pending_acceptance','done','cancelled')), -- 待开始/进行中/已阻塞/待验收/已完成/已取消
	acceptance_enabled INTEGER NOT NULL CHECK(acceptance_enabled IN (0,1)), -- 验收模式快照
	proposed_bp INTEGER CHECK(proposed_bp IS NULL OR proposed_bp BETWEEN 0 AND 10000), -- 待验收拟贡献
	completion_cycle INTEGER NOT NULL DEFAULT 0, -- 当前完成批次，每次提交完成递增
	completion_note TEXT NOT NULL DEFAULT '', -- 完成说明
	completed_at INTEGER, -- 实际完成时间
	completed_deadline_at INTEGER, -- 完成时有效的截止时间
	blocked_reason TEXT NOT NULL DEFAULT '', -- 阻塞原因
	status_reason TEXT NOT NULL DEFAULT '', -- 最近一次取消、恢复、重开的原因
	created_at INTEGER NOT NULL, -- 创建时间
	updated_at INTEGER NOT NULL, -- 修改时间
	created_by TEXT NOT NULL, -- 创建人，不可伪造
	created_by_name TEXT NOT NULL DEFAULT '', -- 创建人姓名快照
	version INTEGER NOT NULL DEFAULT 1, -- 乐观锁版本
	UNIQUE(project_id, number)
);
CREATE INDEX idx_work_items_project_status ON work_items(project_id, status);
CREATE INDEX idx_work_items_assignee ON work_items(assignee_id, status);
CREATE INDEX idx_work_items_deadline ON work_items(deadline_at);

-- 工作项协作人
CREATE TABLE work_collaborators(
	work_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE RESTRICT, -- 工作项
	user_id TEXT NOT NULL, -- 协作人
	added_by TEXT NOT NULL, -- 添加人
	added_at INTEGER NOT NULL, -- 添加时间
	PRIMARY KEY(work_id, user_id)
);

-- 工作项验收记录
CREATE TABLE work_acceptances(
	id TEXT PRIMARY KEY, -- 验收记录编号
	work_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE RESTRICT, -- 工作项
	cycle INTEGER NOT NULL, -- 完成批次
	submitter_id TEXT NOT NULL, -- 提交人
	submitter_name TEXT NOT NULL DEFAULT '', -- 提交人姓名快照
	approver_id TEXT NOT NULL, -- 验收人
	approver_name TEXT NOT NULL DEFAULT '', -- 验收人姓名快照
	proposed_bp INTEGER NOT NULL CHECK(proposed_bp BETWEEN 0 AND 10000), -- 拟贡献快照
	note TEXT NOT NULL, -- 完成说明
	status TEXT NOT NULL CHECK(status IN ('pending','approved','returned','withdrawn','expired')), -- 待验收/通过/退回/撤回/失效
	decision_reason TEXT NOT NULL DEFAULT '', -- 验收意见或失效原因
	decided_by TEXT, -- 处理人
	decided_by_name TEXT NOT NULL DEFAULT '', -- 处理人姓名快照
	decided_at INTEGER, -- 处理时间
	created_at INTEGER NOT NULL, -- 提交时间
	updated_at INTEGER NOT NULL, -- 修改时间
	version INTEGER NOT NULL DEFAULT 1, -- 乐观锁版本
	UNIQUE(work_id, cycle)
);
CREATE UNIQUE INDEX uq_work_acceptance_pending ON work_acceptances(work_id) WHERE status = 'pending';
CREATE INDEX idx_work_acceptances_approver ON work_acceptances(approver_id, status);

-- 截止时间变更：普通改期申请与管理员例外改期
CREATE TABLE deadline_requests(
	id TEXT PRIMARY KEY, -- 申请编号
	work_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE RESTRICT, -- 工作项
	kind TEXT NOT NULL CHECK(kind IN ('request','override')), -- request 改期申请、override 管理员例外改期
	requester_id TEXT NOT NULL, -- 申请人
	requester_name TEXT NOT NULL DEFAULT '', -- 申请人姓名快照
	approver_id TEXT, -- 指定审批人，例外改期为空
	approver_name TEXT NOT NULL DEFAULT '', -- 审批人姓名快照
	old_deadline_at INTEGER NOT NULL, -- 原截止时间
	new_deadline_at INTEGER NOT NULL, -- 目标截止时间
	base_deadline_version INTEGER NOT NULL, -- 申请时的截止版本
	reason TEXT NOT NULL, -- 申请原因
	impact TEXT NOT NULL DEFAULT '', -- 影响说明
	exceeds_project_end INTEGER NOT NULL DEFAULT 0 CHECK(exceeds_project_end IN (0,1)), -- 目标时间是否超过项目结束日期
	status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','withdrawn','expired')), -- 待处理/通过/驳回/撤回/失效
	decision_reason TEXT NOT NULL DEFAULT '', -- 审批意见或失效原因
	decided_by TEXT, -- 处理人
	decided_by_name TEXT NOT NULL DEFAULT '', -- 处理人姓名快照
	decided_at INTEGER, -- 处理时间
	created_at INTEGER NOT NULL, -- 提交时间
	updated_at INTEGER NOT NULL, -- 修改时间
	version INTEGER NOT NULL DEFAULT 1 -- 乐观锁版本
);
CREATE UNIQUE INDEX uq_deadline_request_pending ON deadline_requests(work_id) WHERE status = 'pending';
CREATE INDEX idx_deadline_requests_approver ON deadline_requests(approver_id, status);
CREATE INDEX idx_deadline_requests_requester ON deadline_requests(requester_id, status);

-- 项目进度流水，只追加不修改
CREATE TABLE progress_entries(
	id TEXT PRIMARY KEY, -- 流水编号
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT, -- 项目
	work_id TEXT REFERENCES work_items(id) ON DELETE RESTRICT, -- 关联工作项，人工纠正为空
	kind TEXT NOT NULL CHECK(kind IN ('completion','reversal','adjustment')), -- 完成贡献/冲回/人工纠正
	delta_bp INTEGER NOT NULL, -- 带正负的变更量
	before_bp INTEGER NOT NULL CHECK(before_bp BETWEEN 0 AND 10000), -- 变更前进度
	after_bp INTEGER NOT NULL CHECK(after_bp BETWEEN 0 AND 10000), -- 变更后进度
	cycle INTEGER, -- 完成批次，可空
	reverses_id TEXT UNIQUE REFERENCES progress_entries(id) ON DELETE RESTRICT, -- 被冲回的流水，每条只能冲回一次
	reason TEXT NOT NULL DEFAULT '', -- 原因或完成说明
	actor_id TEXT NOT NULL, -- 操作人
	actor_name TEXT NOT NULL DEFAULT '', -- 操作人姓名快照
	created_at INTEGER NOT NULL -- 发生时间
);
CREATE UNIQUE INDEX uq_progress_completion ON progress_entries(work_id, cycle) WHERE kind = 'completion';
CREATE INDEX idx_progress_project ON progress_entries(project_id, created_at);

-- 工作项评论
CREATE TABLE work_comments(
	id TEXT PRIMARY KEY, -- 评论编号
	work_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE RESTRICT, -- 工作项
	body TEXT NOT NULL, -- 评论正文（纯文本，前端按文本渲染）
	author_id TEXT NOT NULL, -- 作者
	author_name TEXT NOT NULL DEFAULT '', -- 作者姓名快照
	edited_at INTEGER, -- 编辑时间
	hidden_at INTEGER, -- 管理隐藏时间
	created_at INTEGER NOT NULL, -- 创建时间
	updated_at INTEGER NOT NULL, -- 修改时间
	version INTEGER NOT NULL DEFAULT 1 -- 乐观锁版本
);
CREATE INDEX idx_work_comments_work ON work_comments(work_id, created_at);

-- 工作项附件，文件保存在数据目录 work-attachments 下，使用随机存储名
CREATE TABLE work_attachments(
	id TEXT PRIMARY KEY, -- 附件编号
	work_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE RESTRICT, -- 工作项
	original_name TEXT NOT NULL, -- 原文件名
	storage_key TEXT NOT NULL UNIQUE, -- 服务端生成的存储标识
	mime_type TEXT NOT NULL, -- 校验后的类型
	size INTEGER NOT NULL, -- 字节数
	sha256 TEXT NOT NULL, -- 内容校验
	uploader_id TEXT NOT NULL, -- 上传者
	uploader_name TEXT NOT NULL DEFAULT '', -- 上传者姓名快照
	state TEXT NOT NULL CHECK(state IN ('pending','active','removed')), -- 待确认/有效/移除
	created_at INTEGER NOT NULL, -- 上传时间
	updated_at INTEGER NOT NULL, -- 修改时间
	removed_by TEXT -- 移除人
);
CREATE INDEX idx_work_attachments_work ON work_attachments(work_id, state);

-- 审计事件，只追加
CREATE TABLE audit_events(
	id TEXT PRIMARY KEY, -- 审计编号
	actor_id TEXT NOT NULL, -- 操作人
	actor_name TEXT NOT NULL DEFAULT '', -- 操作人姓名快照
	action TEXT NOT NULL, -- 动作编码
	resource_kind TEXT NOT NULL, -- 目标类型
	resource_id TEXT NOT NULL DEFAULT '', -- 目标编号
	project_id TEXT, -- 所属项目，可空
	before TEXT NOT NULL DEFAULT '', -- 脱敏变更前快照 JSON
	after TEXT NOT NULL DEFAULT '', -- 脱敏变更后快照 JSON
	reason TEXT NOT NULL DEFAULT '', -- 原因
	request_id TEXT NOT NULL DEFAULT '', -- 请求追踪号
	occurred_at INTEGER NOT NULL -- 发生时间
);
CREATE INDEX idx_audit_time ON audit_events(occurred_at);
CREATE INDEX idx_audit_project ON audit_events(project_id, occurred_at);
CREATE INDEX idx_audit_resource ON audit_events(resource_kind, resource_id);

-- 通知业务事件，event_key 唯一保证同一业务事件只生成一次
CREATE TABLE notification_events(
	id TEXT PRIMARY KEY, -- 事件编号
	event_key TEXT NOT NULL UNIQUE, -- 唯一业务事件键
	kind TEXT NOT NULL, -- 事件类型
	project_id TEXT, -- 关联项目
	work_id TEXT, -- 关联工作项
	payload TEXT NOT NULL DEFAULT '{}', -- 最小必要事件快照 JSON
	occurred_at INTEGER NOT NULL -- 发生时间
);

-- 站内通知，按收件人保存已读与清空状态
CREATE TABLE inbox_messages(
	id TEXT PRIMARY KEY, -- 站内消息编号
	event_id TEXT NOT NULL REFERENCES notification_events(id) ON DELETE RESTRICT, -- 来源事件
	recipient_id TEXT NOT NULL, -- 收件人
	title TEXT NOT NULL, -- 标题
	summary TEXT NOT NULL DEFAULT '', -- 脱敏摘要
	read_at INTEGER, -- 已读时间
	hidden_at INTEGER, -- 清空时间
	created_at INTEGER NOT NULL, -- 生成时间
	UNIQUE(event_id, recipient_id)
);
CREATE INDEX idx_inbox_recipient ON inbox_messages(recipient_id, created_at);

-- 外部渠道授权：管理员允许哪些现有渠道可被用户绑定，可限定项目
CREATE TABLE notification_channel_grants(
	channel_id TEXT NOT NULL, -- 现有外部渠道 ID（state.json）
	project_id TEXT NOT NULL DEFAULT '', -- 限定项目，空字符串表示全部项目
	granted_by TEXT NOT NULL, -- 授权人
	granted_at INTEGER NOT NULL, -- 授权时间
	PRIMARY KEY(channel_id, project_id)
);

-- 用户外部渠道绑定与事件订阅，不复制明文渠道密钥
CREATE TABLE notification_bindings(
	id TEXT PRIMARY KEY, -- 绑定编号
	user_id TEXT NOT NULL, -- 用户
	channel_id TEXT NOT NULL, -- 现有外部渠道 ID
	project_id TEXT NOT NULL DEFAULT '', -- 可选项目限制，空字符串表示全部
	event_kinds TEXT NOT NULL DEFAULT '[]', -- 订阅事件集合 JSON 数组
	enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)), -- 是否启用
	created_at INTEGER NOT NULL, -- 创建时间
	updated_at INTEGER NOT NULL, -- 修改时间
	UNIQUE(user_id, channel_id, project_id)
);

-- 持久提醒计划
CREATE TABLE reminder_jobs(
	id TEXT PRIMARY KEY, -- 提醒编号
	work_id TEXT NOT NULL REFERENCES work_items(id) ON DELETE RESTRICT, -- 工作项
	deadline_version INTEGER NOT NULL, -- 截止版本，版本变化后作废
	kind TEXT NOT NULL CHECK(kind IN ('advance','day_of','due','overdue','immediate')), -- 提前/当天/到期/逾期/创建时立即临期
	due_at INTEGER NOT NULL, -- 到期执行时刻
	window_key TEXT NOT NULL, -- 去重时间窗口
	state TEXT NOT NULL CHECK(state IN ('pending','generated','void')), -- 待执行/已生成/作废
	lease_until INTEGER, -- 领取租约到期时间
	created_at INTEGER NOT NULL, -- 创建时间
	updated_at INTEGER NOT NULL, -- 修改时间
	UNIQUE(work_id, deadline_version, kind, window_key)
);
CREATE INDEX idx_reminder_due ON reminder_jobs(state, due_at);

-- 外部渠道投递（事务发件箱），至少一次语义
CREATE TABLE notification_deliveries(
	id TEXT PRIMARY KEY, -- 投递编号
	event_id TEXT NOT NULL REFERENCES notification_events(id) ON DELETE RESTRICT, -- 事件
	recipient_id TEXT NOT NULL, -- 收件人
	channel_id TEXT NOT NULL, -- 渠道
	dedupe_key TEXT NOT NULL UNIQUE, -- 唯一投递键
	title TEXT NOT NULL, -- 最小摘要标题
	summary TEXT NOT NULL DEFAULT '', -- 最小摘要正文，不含描述、附件和凭据
	status TEXT NOT NULL CHECK(status IN ('pending','sending','succeeded','failed','void')), -- 待发/发送中/成功/失败/作废
	attempts INTEGER NOT NULL DEFAULT 0, -- 尝试次数
	next_attempt_at INTEGER NOT NULL, -- 下次尝试时间
	lease_until INTEGER, -- 租约到期
	last_error TEXT NOT NULL DEFAULT '', -- 脱敏错误
	sent_at INTEGER, -- 成功时间
	urgent INTEGER NOT NULL DEFAULT 0 CHECK(urgent IN (0,1)), -- 是否紧急，可按项目配置跳过免打扰
	created_at INTEGER NOT NULL, -- 创建时间
	updated_at INTEGER NOT NULL -- 修改时间
);
CREATE INDEX idx_deliveries_due ON notification_deliveries(status, next_attempt_at);

-- 幂等请求记录
CREATE TABLE idempotency_records(
	actor_id TEXT NOT NULL, -- 请求人
	operation TEXT NOT NULL, -- 动作
	key TEXT NOT NULL, -- 幂等键
	request_hash TEXT NOT NULL, -- 请求内容摘要
	result_ref TEXT NOT NULL, -- 已提交业务结果（响应 JSON）
	expires_at INTEGER NOT NULL, -- 保留到期时间
	PRIMARY KEY(actor_id, operation, key)
);
`

// collabSchemaV2 预置默认工作项类型；角色预置在代码中按编码幂等创建。
const collabSchemaV2 = `
INSERT INTO work_types(id, code, name, enabled, sort_order, created_at, updated_at) VALUES
	('type-requirement', 'requirement', '需求', 1, 10, 0, 0),
	('type-bug', 'bug', 'BUG', 1, 20, 0, 0),
	('type-task', 'task', '任务', 1, 30, 0, 0),
	('type-optimization', 'optimization', '优化', 1, 40, 0, 0);
INSERT INTO collab_meta(key, value) VALUES('authz_epoch', '1');
`

// collabSchemaV3 为工作项添加手填项目名称，并持久保存账号在各所属项目内使用过的名称。
const collabSchemaV3 = `
-- 手填项目名称，独立于所属项目；历史工作项留空，待用户补齐
ALTER TABLE work_items ADD COLUMN work_project_name TEXT NOT NULL DEFAULT '';
CREATE TABLE work_project_names(
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT, -- 所属项目编号，隔离不同项目的历史选项
	user_id TEXT NOT NULL, -- 填写名称的账号编号，个人历史相互隔离
	name TEXT NOT NULL, -- 去除首尾空白后的项目名称，最多 80 字
	last_used_at INTEGER NOT NULL, -- 最近成功保存时间，UTC 毫秒时间戳
	PRIMARY KEY(project_id, user_id, name)
);
`

// collabSchemaV4 补齐协作人、通知渠道与幂等有效期查询索引。
const collabSchemaV4 = `
CREATE INDEX idx_work_collaborators_user ON work_collaborators(user_id);
CREATE INDEX idx_notification_bindings_channel ON notification_bindings(channel_id);
CREATE INDEX idx_idempotency_records_expires ON idempotency_records(expires_at);
`

// collabSchemaV5 新增插件云端存档、街机云豆钱包、流水账本、账号间借款、对局记录与战绩汇总表。
const collabSchemaV5 = `
-- 插件云端存档，按账号、插件与槽位严格隔离
CREATE TABLE plugin_saves(
	user_id TEXT NOT NULL, -- 归属账号编号
	plugin_id TEXT NOT NULL, -- 插件标识
	slot TEXT NOT NULL, -- 存档槽位
	encoding TEXT NOT NULL DEFAULT 'identity' CHECK(encoding IN ('identity','gzip')), -- 载荷编码方式
	payload_text TEXT NOT NULL, -- UTF-8 JSON 原文或 gzip 后的 base64 文本
	raw_bytes INTEGER NOT NULL, -- 解压后 UTF-8 JSON 字节数
	sha256 TEXT NOT NULL, -- 解压后 UTF-8 JSON 的 SHA-256 十六进制摘要
	revision INTEGER NOT NULL DEFAULT 1, -- 乐观锁版本号
	migrated_from_local INTEGER NOT NULL DEFAULT 0, -- 是否由本地首次迁移而来
	updated_at INTEGER NOT NULL, -- 更新时间，UTC 毫秒时间戳
	PRIMARY KEY(user_id, plugin_id, slot)
);

-- 街机云豆钱包与长期成长状态
CREATE TABLE arcade_wallets(
	user_id TEXT PRIMARY KEY, -- 归属账号编号
	balance INTEGER NOT NULL DEFAULT 500, -- 当前云豆余额
	starter_granted INTEGER NOT NULL DEFAULT 1, -- 是否已发放新手启动云豆
	migrated_from_local INTEGER NOT NULL DEFAULT 0, -- 是否由本地首次迁移而来
	last_checkin_date TEXT NOT NULL DEFAULT '', -- 最近签到日期（Asia/Shanghai YYYY-MM-DD）
	checkin_streak INTEGER NOT NULL DEFAULT 0, -- 连续签到天数（1-7）
	daily_solo_earned INTEGER NOT NULL DEFAULT 0, -- 当日单人已获得云豆
	daily_solo_date TEXT NOT NULL DEFAULT '', -- 当日单人累计所属日期
	current_streak INTEGER NOT NULL DEFAULT 0, -- 当前连胜场数
	best_streak INTEGER NOT NULL DEFAULT 0, -- 历史最高连胜场数
	total_wins INTEGER NOT NULL DEFAULT 0, -- 累计胜场
	total_losses INTEGER NOT NULL DEFAULT 0, -- 累计负场
	total_draws INTEGER NOT NULL DEFAULT 0, -- 累计平局
	online_matches INTEGER NOT NULL DEFAULT 0, -- 累计联机场数
	repaid_on_time_count INTEGER NOT NULL DEFAULT 0, -- 累计按时结清借款次数
	unlocked_features_json TEXT NOT NULL DEFAULT '{}', -- 永久解锁的辅助功能映射 JSON
	temp_features_json TEXT NOT NULL DEFAULT '{}', -- 限时辅助功能到期时间 JSON
	round_features_json TEXT NOT NULL DEFAULT '{}', -- 单局体验辅助次数 JSON
	achievements_json TEXT NOT NULL DEFAULT '[]', -- 已解锁成就 ID 列表 JSON
	updated_at INTEGER NOT NULL -- 更新时间，UTC 毫秒时间戳
);

-- 街机云豆不可变流水账本
CREATE TABLE arcade_ledger(
	id TEXT PRIMARY KEY, -- 流水编号
	user_id TEXT NOT NULL, -- 归属账号编号
	idempotency_key TEXT, -- 客户端幂等键，可空
	delta INTEGER NOT NULL, -- 本次变动值
	balance_after INTEGER NOT NULL, -- 变动后余额
	kind TEXT NOT NULL, -- 变动类型
	label TEXT NOT NULL, -- 中文说明
	meta_json TEXT NOT NULL DEFAULT '{}', -- 附加元数据 JSON
	created_at INTEGER NOT NULL -- 创建时间，UTC 毫秒时间戳
);
CREATE UNIQUE INDEX idx_arcade_ledger_idem ON arcade_ledger(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL AND idempotency_key <> '';
CREATE INDEX idx_arcade_ledger_user_created ON arcade_ledger(user_id, created_at DESC);

-- 账号间云豆借款记录
CREATE TABLE arcade_loans(
	id TEXT PRIMARY KEY, -- 借款编号
	borrower_user_id TEXT NOT NULL, -- 借款人账号编号
	lender_user_id TEXT NOT NULL, -- 出借人账号编号
	amount INTEGER NOT NULL, -- 本金
	principal_repaid INTEGER NOT NULL DEFAULT 0, -- 已归还总额
	interest_rate INTEGER NOT NULL DEFAULT 0 CHECK(interest_rate IN (0,5,10)), -- 利率百分比
	repay_mode TEXT NOT NULL DEFAULT 'days' CHECK(repay_mode IN ('days','rounds')), -- 还款周期方式
	repay_days INTEGER NOT NULL DEFAULT 7, -- 按天还款天数
	repay_rounds INTEGER NOT NULL DEFAULT 10, -- 按局还款局数
	rounds_elapsed INTEGER NOT NULL DEFAULT 0, -- 已推进对局数
	due_at INTEGER, -- 到期时间，UTC 毫秒时间戳
	status TEXT NOT NULL CHECK(status IN ('pending','active','rejected','repaid','forgiven')), -- 借款状态
	note TEXT NOT NULL DEFAULT '', -- 借款备注
	created_at INTEGER NOT NULL, -- 创建时间
	updated_at INTEGER NOT NULL, -- 更新时间
	decided_at INTEGER, -- 审批时间
	settled_at INTEGER -- 结清或豁免时间
);
CREATE INDEX idx_arcade_loans_borrower ON arcade_loans(borrower_user_id);
CREATE INDEX idx_arcade_loans_lender ON arcade_loans(lender_user_id);
CREATE INDEX idx_arcade_loans_status ON arcade_loans(status);

-- 街机对局记录
CREATE TABLE arcade_matches(
	id TEXT PRIMARY KEY, -- 对局编号
	user_id TEXT NOT NULL, -- 归属账号编号
	game_key TEXT NOT NULL, -- 游戏标识
	mode TEXT NOT NULL CHECK(mode IN ('solo','online','coop')), -- 模式
	difficulty TEXT NOT NULL DEFAULT 'standard', -- 难度
	outcome TEXT, -- 结果：win/loss/draw
	score INTEGER NOT NULL DEFAULT 0, -- 得分
	is_landlord INTEGER NOT NULL DEFAULT 0, -- 斗地主是否为地主
	delta INTEGER NOT NULL DEFAULT 0, -- 对局本身结算云豆变动
	status TEXT NOT NULL CHECK(status IN ('started','settled','aborted')), -- 对局状态
	room_ref TEXT NOT NULL DEFAULT '', -- 房间引用
	started_at INTEGER NOT NULL, -- 开局时间
	settled_at INTEGER -- 结算时间
);
CREATE INDEX idx_arcade_matches_user_settled ON arcade_matches(user_id, settled_at DESC);

-- 街机分游戏战绩汇总
CREATE TABLE arcade_stats(
	user_id TEXT NOT NULL, -- 归属账号编号
	game_key TEXT NOT NULL, -- 游戏标识
	wins INTEGER NOT NULL DEFAULT 0, -- 胜场
	losses INTEGER NOT NULL DEFAULT 0, -- 负场
	draws INTEGER NOT NULL DEFAULT 0, -- 平局
	best_score INTEGER NOT NULL DEFAULT 0, -- 最高分
	last_played_at INTEGER NOT NULL, -- 最近游玩时间
	PRIMARY KEY(user_id, game_key)
);
`
