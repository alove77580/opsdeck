// 作者：Lethe；创建日期：2026-10-12。
// 旧版固定角色已迁移为动态角色授权，role 仅作兼容读取，不再用于任何界面判断。
export type User = { id: string; username: string; name?: string; email?: string; avatar?: string; plan?: string; role?: string; isSuper?: boolean; cloudMode?: boolean; serverUpdateEnabled?: boolean; permissionVersion?: string; localMode?: boolean }
export type ManualSiteBinding = { id: string; name: string; domains: string[]; path: string }
export type Server = { id: string; name: string; host: string; port: number; username: string; fingerprint: string; backupDir: string; jarDir: string; jarDirs?: string[]; allowedSiteRoots?: string[]; manualSites?: ManualSiteBinding[]; jarConcurrency?: number; readOnly: boolean; production?: boolean; hasCredentials: boolean }
export type Site = { containerId?: string; source?: string; configFile?: string; trustStatus?: string; id: string; name: string; note: string; domains: string[]; path: string; realPath: string; link: boolean; linkTarget: string; primary: string; shared: string[]; valid: boolean; problem: string }
export type DirectoryMount = { source: string; target: string; readOnly: boolean; initialize: boolean }
export type ContainerMount = { source: string; target: string; type: string; readOnly: boolean }
export type Container = { mounts?: ContainerMount[]; id: string; name: string; image: string; state: string; health: string; composeFile: string; project: string; service: string; jarPath: string; dockerfile: string; deployMode?: string; imageJarPath?: string; deployable: boolean; reason: string; logDirs: string[] }
export type ServerResources = { cpuCores: number; memoryTotal: number; memoryAvailable: number }
export type ServerEnvironment = { os: string; osId?: string; osVersionId?: string; osLike?: string; arch: string; packageManager?: string; hasCurl?: boolean; hasWget?: boolean; user: string; isRoot: boolean; canSudo: boolean; inDockerGroup?: boolean; dockerAvailable: boolean; dockerStatus?: 'ready' | 'stopped' | 'no_permission' | 'missing' | string; dockerBinary?: string; dockerVersion: string; composeAvailable: boolean; webServers: string[]; containerWebDetected?: boolean; port80InUse?: boolean; port443InUse?: boolean; diskRootFree?: number; diskDockerFree?: number; systemdAvailable: boolean; panels: string[]; region?: 'cn' | 'global' | 'unknown' | string; recommendedMirror?: 'aliyun' | 'tuna' | 'official' | string; regionReason?: string }
export type EnvMirrorOption = { id: 'aliyun' | 'tuna' | 'official' | string; label: string; description: string }
export type EnvRecommendation = { id: string; category: string; title: string; status: string; severity: string; actionLabel: string; summary: string; impact: string; canInstall: boolean; installBlockedReason?: string; panelManaged?: boolean; mutexGroup?: string; warning?: string; manualCommand?: string }
export type EnvRecommendationsResponse = { serverId: string; serverName: string; production: boolean; readOnly: boolean; canInstallPerm: boolean; discovered: boolean; discoveredAt?: string; environment?: ServerEnvironment; region: string; recommendedMirror: string; regionReason: string; availableMirrors: EnvMirrorOption[]; panelManaged: boolean; items: EnvRecommendation[] }
export type Discovery = { resources?: ServerResources; environment?: ServerEnvironment; recommendedJarConcurrency?: number; sites: Site[]; containers: Container[]; images: Record<string, string>[]; backups: { path: string; free: number; reason: string }[]; warnings: string[]; at: string }
export type Artifact = { protectedReason?: string; uploadDirs?: string[]; id: string; name: string; kind: string; size: number; expanded: number; sha256: string; root: string; created: string }
export type TransferProgress = { sent: number; total: number; bytesPerSecond: number; started: string; updated: string; complete: boolean }
export type ScheduledReleasePlan = { remoteScheduled?: boolean; remoteScheduler?: string; remoteDir?: string; remoteUnit?: string; remoteSyncedAt?: string; remoteSyncError?: string }
export type Task = { scheduledFor?: string; releasePlan?: ScheduledReleasePlan; jarPath?: string; started?: string; queuePosition?: number; queueBlocked?: boolean; transfer?: TransferProgress; directoryMounts?: DirectoryMount[]; uploadDir?: string; id: string; serverId: string; serverName: string; kind: string; target: string; targetName: string; siteNote?: string; artifactId: string; backupPath: string; backupDeletedAt?: string; originalTask?: string; status: string; actor: string; actorId?: string; actorName?: string; reuseTaskId?: string; created: string; finished?: string; events: { at: string; message: string }[]; database?: ReleaseDatabase }

export type BackupPolicy = { enabled: boolean; intervalHours: number; keepCount: number; nextRunAt?: string; lastAttempt?: string; lastSuccess?: string; lastError?: string }
export type BackupEntry = { taskId: string; path: string; target: string; targetName: string; kind: string; status: string; created: string; size: number; exists: boolean; problem: string; protected: string }

export type ArtifactPolicy = { groupBy: 'filename' | 'kind'; enabled: boolean; keepCount: number; lastAttempt?: string; lastSuccess?: string; lastDeleted: number; lastError?: string }

export type NotificationChannel = { id: string; name: string; kind: string; enabled: boolean; onSuccess: boolean; onFailure: boolean; hasConfig: boolean; lastAttempt?: string; lastResult?: string }

export type MyNotification = { key: string; source: 'task' | 'ai' | 'project'; taskId?: string; recordId?: string; projectId?: string; workId?: string; restricted?: boolean; title: string; summary: string; context: string; actorName: string; status: string; created: string; read: boolean }

// 发布附带的数据库变更：后端任务记录、发布弹窗的可选连接与提交草稿。
export type SQLTableRef = { schema: string; table: string }
export type ReleaseDatabaseBackup = { schema: string; table: string; backup: string; rows: number }
export type ReleaseDatabase = { connectionId: string; connectionName: string; driver: string; host: string; port: number; revision: string; database?: string; schema: string; production: boolean; phase: 'before' | 'after'; scriptSha256: string; statements: number; hasRollback: boolean; tables: SQLTableRef[]; noBackup: boolean; status: string; executed: number; backups?: ReleaseDatabaseBackup[]; backupsDroppedAt?: string; needsReview?: boolean; dropping?: boolean; restoreStatus?: string; restoredAt?: string; error?: string }
export type ReleaseDatabaseOption = { id: string; name: string; driver: string; database: string; username: string; production: boolean; revision: string }
export type ReleaseTableInfo = { schema: string; table: string; rows: number; exists: boolean }
export type ReleaseDatabaseDraft = { connectionId: string; connectionName: string; driver: string; production: boolean; revision: string; database: string; schema: string; phase: 'before' | 'after'; sql: string; rollbackSql: string; tables: SQLTableRef[]; noBackup: boolean; statements: number }
