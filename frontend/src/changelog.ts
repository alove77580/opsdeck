// 作者：Lethe；创建日期：2026-10-28。
export type ChangelogEntry = { id: string; date: string; category: string; title: string; description: string; scopes: string[]; commit?: string; pendingScopes?: string[] }
export type ChangelogRelease = { id: string; version: string; commit: string; builtAt: string; deployedAt: string; mode: string; entries: ChangelogEntry[] }
export type ChangelogResponse = { published: boolean; entries: ChangelogEntry[]; releases: ChangelogRelease[]; historyError?: string }
export const changelogScopes: Record<string, string> = { frontend: '前端', backend: '后端', deployment: '部署工具', all: '前后端' }
