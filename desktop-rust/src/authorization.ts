// 作者：Lethe；创建日期：2026-11-09。
// 当前账号授权的集中封装：能力、菜单、工作区与权限版本。前端判断只用于展示，后端对每个操作同等或更严格校验。
import { reactive } from 'vue'
import { api } from './api'

export type MenuItem = { code: string; workspace: string; label: string; icon: string; perm: string; order: number; group: string; enabled: boolean }
export type WorkspaceInfo = { code: string; label: string; icon: string }
export type RoleBrief = { id: string; code: string; name: string; systemKind?: string; enabled?: boolean }
export type Authorization = {
  user: { id: string; username: string; name: string }
  roles: RoleBrief[]
  super: boolean
  permissions: string[]
  workspaces: WorkspaceInfo[]
  menus: MenuItem[]
  permissionVersion: string
  serverScope: 'all' | 'partial' | 'none'
}

export const authz = reactive<{ data: Authorization | null; perms: Set<string>; generation: number }>({ data: null, perms: new Set(), generation: 0 })

export function can(perm: string) { return authz.perms.has(perm) }
export function canAny(...perms: string[]) { return perms.some(can) }

// 读取最新授权；账号切换后旧请求结果丢弃。
export async function loadAuthorization() {
  const generation = authz.generation
  const result = await api<Authorization>('/api/me/authorization')
  if (generation !== authz.generation) return authz.data
  authz.data = result
  authz.perms = new Set(result.permissions)
  return result
}

export function clearAuthorization() {
  authz.generation++
  authz.data = null
  authz.perms = new Set()
}

export function menusOf(workspace: string) { return (authz.data?.menus || []).filter(m => m.workspace === workspace) }
export function menuAllowed(code: string) { return !!authz.data?.menus.some(m => m.code === code) }
export function workspaceOfMenu(code: string) { return authz.data?.menus.find(m => m.code === code)?.workspace }
