// 作者：Lethe；创建日期：2026-11-10。
export type AgentReleaseGrant = {
  serverId: string; artifactId: string; kind: 'site' | 'jar'; target: string
  expectedRealPath?: string; expectedShared?: string[]; sharedConfirmed?: boolean
  expectedContainerId?: string; uploadDir?: string; externalUpload?: boolean
}
export type AgentPermissions = { releaseGrant: AgentReleaseGrant | null; allowCodeWrite: boolean; ready: boolean }
export const emptyAgentPermissions = (): AgentPermissions => ({ releaseGrant: null, allowCodeWrite: false, ready: true })
export type AgentStep = { id: string; tool: string; title: string; status: string; summary?: string; created: string; finished?: string }
export type AgentChange = { path: string; before: string; after: string; status?: string }
