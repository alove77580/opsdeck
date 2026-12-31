export type PresenceStatus = 'idle' | 'in_game' | 'dnd' | 'stealth'

export type InviteStatus =
  | 'sending'
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'busy'
  | 'dnd'
  | 'stealth'
  | 'room_full'
  | 'timeout'
  | 'offline'
  | 'cancelled'
  | 'error'

export interface PeerInfo {
  peerId: string
  nickname: string
  deviceName: string
  ip: string
  signalPort: number
  status: PresenceStatus
  gameKey: string | null
  roomId: string | null
  lastSeenMs: number
  manual?: boolean
}

export interface RoomMember {
  peerId: string
  nickname: string
  deviceName: string
  seat: number
  role: 'host' | 'guest'
  connected: boolean
  isAi?: boolean
  ready?: boolean
}

export interface RoomSpectator {
  peerId: string
  nickname: string
  deviceName: string
  connected: boolean
  joinedAt?: number
}

export interface ReconnectWaitState {
  disconnectedPeerIds: string[]
  disconnectedNames: string[]
  expiresAt: number
}

export interface PeerRoomSummary {
  roomId: string
  roomCode: string
  gameKey: string
  gameTitle: string
  phase: 'lobby' | 'playing'
  playerCount: number
  maxPlayers: number
  spectatorCount: number
  allowSpectate: boolean
}

export interface MatchRecordSummary {
  roomId: string
  roomCode: string
  gameKey: string
  gameTitle: string
  myRole: 'host' | 'guest' | 'spectator'
  mySeat: number
  hostPeerId: string
  roundId: number
  phase: 'playing' | 'waiting_reconnect' | 'completed' | 'aborted' | string
  statusReason?: string
  startedAt: number
  updatedAt: number
  endedAt?: number
  reconnectExpiresAt: number
  recoverable: boolean
  actionCount: number
  playerNames: string[]
}

export interface OutgoingInvite {
  inviteId: string
  peerId: string
  peerName: string
  deviceName: string
  status: InviteStatus
  reason?: string
  createdAt: number
  expiresAt: number
}

/**
 * 房主全员伪装暂停权威状态快照（由新版宿主维护并随房间快照下发）。
 */
export interface BossControlState {
  roundId: number
  controlSeq: number
  paused: boolean
  ts: number
}

export interface RoomSnapshot {
  roomId: string
  roomCode: string
  roomToken: string
  gameKey: string
  gameTitle: string
  maxPlayers: number
  hostPeerId: string
  hostIp: string
  hostPort: number
  myRole: 'host' | 'guest' | 'spectator'
  mySeat: number
  phase: 'lobby' | 'playing'
  roundId?: number
  bossControl?: BossControlState | null
  spectators?: RoomSpectator[]
  pausedForReconnect?: ReconnectWaitState | null
  allowSpectate?: boolean
  fillWithAi: boolean
  members: RoomMember[]
  invites: OutgoingInvite[]
}

export interface IncomingInvite {
  inviteId: string
  roomId: string
  roomCode: string
  gameKey: string
  gameTitle: string
  maxPlayers: number
  currentPlayers: number
  hostPeerId: string
  hostName: string
  hostDevice: string
  hostIp: string
  hostPort: number
  expiresAt: number
  theme?: string
  muted?: boolean
}

export interface PendingJoin {
  roomId: string
  roomCode: string
  roomToken: string
  gameKey: string
  gameTitle: string
  maxPlayers: number
  hostPeerId: string
  hostName: string
  hostDevice: string
  hostIp: string
  hostPort: number
  seat: number
}

export type LoanStatus = 'pending' | 'active' | 'repaid' | 'rejected' | 'forgiven'
export type LoanRepayMode = 'days' | 'rounds'

export interface LoanRecord {
  loanId: string
  borrowerPeerId: string
  borrowerName: string
  lenderPeerId: string
  lenderName: string
  paidTotal?: number
  principal: number
  interestRate: 0 | 5 | 10 | number
  totalDue: number
  remaining: number
  repayMode: LoanRepayMode
  repayDays?: number | null
  repayRounds?: number | null
  roundsElapsed?: number
  createdAt: number
  repayDueAt?: number | null
  status: LoanStatus
  note?: string
  pendingSync?: boolean
  updatedAt: number
}

export interface EconomyLedgerSnapshot {
  balance: number
  loans: LoanRecord[]
  overdueCount: number
  hasOverdue: boolean
}

export interface LanStateSnapshot {
  enabled: boolean
  running: boolean
  signalPort: number
  selfPeer: PeerInfo
  peers: PeerInfo[]
  room: RoomSnapshot | null
  currentInvite: IncomingInvite | null
  pendingJoin: PendingJoin | null
  firewallHint: boolean
  muted: boolean
  backgroundEnabled: boolean
  recoverableMatches?: MatchRecordSummary[]
  nicknameValid?: boolean
  nicknameReason?: string
}

export interface ReplyInviteResult {
  ok: boolean
  accepted?: boolean
  reason?: string
  error?: string
  pendingJoin?: PendingJoin
}

export interface LanProfilePatch {
  nickname?: string
  status?: PresenceStatus
  gameKey?: string | null
  muted?: boolean
  theme?: string
}

export interface LanEventMap {
  state: LanStateSnapshot
  peers: { peers: PeerInfo[] }
  invite_incoming: { invite: IncomingInvite }
  invite_closed: { inviteId: string; reason: string }
  invite_status: { inviteId: string; peerId: string; status: InviteStatus; reason?: string }
  room_state: { room: RoomSnapshot | null }
  game_start: { room: RoomSnapshot; initData: unknown; roundId?: number; recovered?: boolean; ts?: number }
  game_action: { fromPeerId: string; fromSeat: number; actionType: string; payload: unknown; roundId?: number; seq?: number; ts?: number; replayed?: boolean }
  game_end: { room?: RoomSnapshot | null; reason?: string; roundId?: number }
  peer_left: { peerId: string; seat: number; grace: boolean }
  room_closed: { reason: string }
  pending_join: { pendingJoin: PendingJoin }
  loan_updated: { ledger?: EconomyLedgerSnapshot; loan?: LoanRecord; action?: string; peerId?: string }
  pong: Record<string, never>
}

export type LanEventName = keyof LanEventMap

type AnyHandler = (data: unknown) => void

export function isLanSupported(): boolean {
  if (typeof window === 'undefined') return false
  const lan = window.opsdeckPlugin?.lan
  return Boolean(lan && typeof lan.getState === 'function' && typeof lan.eventsUrl === 'function')
}

export function presenceLabel(status: PresenceStatus): string {
  switch (status) {
    case 'idle':
      return '空闲'
    case 'in_game':
      return '游戏中'
    case 'dnd':
      return '勿扰'
    case 'stealth':
      return '伪装中'
    default:
      return '未知'
  }
}

export function inviteStatusLabel(status: InviteStatus): string {
  switch (status) {
    case 'sending':
      return '发送中'
    case 'pending':
      return '等待回应'
    case 'accepted':
      return '已接受'
    case 'declined':
      return '已拒绝'
    case 'busy':
      return '忙碌中'
    case 'dnd':
      return '对方勿扰'
    case 'stealth':
      return '对方忙碌(伪装)'
    case 'room_full':
      return '房间已满'
    case 'timeout':
      return '已超时'
    case 'offline':
      return '已离线'
    case 'cancelled':
      return '已取消'
    case 'error':
      return '发送失败'
    default:
      return status
  }
}

export function parseHostPort(input: string): { host: string; port?: number } | null {
  const raw = input.trim()
  if (!raw) return null
  if (raw.startsWith('[')) {
    const closeIdx = raw.indexOf(']')
    if (closeIdx <= 1) return null
    const host = raw.slice(1, closeIdx)
    const rest = raw.slice(closeIdx + 1)
    if (!rest) return { host }
    if (rest.startsWith(':')) {
      const port = Number(rest.slice(1))
      if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
      return { host, port }
    }
    return null
  }
  const colonIdx = raw.lastIndexOf(':')
  if (colonIdx > 0 && raw.indexOf(':') === colonIdx) {
    const host = raw.slice(0, colonIdx).trim()
    const portStr = raw.slice(colonIdx + 1).trim()
    if (!host) return null
    const port = Number(portStr)
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
    return { host, port }
  }
  return { host: raw }
}

const UNSUPPORTED_MSG = '需升级桌面端支持局域网联机'

export class OnlineLanClient {
  private ws: WebSocket | null = null
  private reconnectTimer: number | null = null
  private pingTimer: number | null = null
  private reconnectAttempt = 0
  private disposed = false
  private started = false
  private listeners = new Map<LanEventName, Set<AnyHandler>>()
  private connListeners = new Set<(connected: boolean) => void>()
  public wsConnected = false

  get supported(): boolean {
    return isLanSupported()
  }

  private requireLan(): OpsdeckPluginLanApi {
    const lan = window.opsdeckPlugin?.lan
    if (!lan || typeof lan.getState !== 'function') {
      throw new Error(UNSUPPORTED_MSG)
    }
    return lan
  }

  on<K extends LanEventName>(event: K, handler: (data: LanEventMap[K]) => void): () => void {
    let set = this.listeners.get(event)
    if (!set) {
      set = new Set()
      this.listeners.set(event, set)
    }
    const wrapped = handler as AnyHandler
    set.add(wrapped)
    return () => {
      set?.delete(wrapped)
    }
  }

  onConnectionChange(handler: (connected: boolean) => void): () => void {
    this.connListeners.add(handler)
    return () => {
      this.connListeners.delete(handler)
    }
  }

  private setWsConnected(next: boolean): void {
    if (this.wsConnected === next) return
    this.wsConnected = next
    for (const cb of this.connListeners) {
      try {
        cb(next)
      } catch { /* ignore listener errors */ }
    }
  }

  private emit(event: string, data: unknown): void {
    const set = this.listeners.get(event as LanEventName)
    if (!set || set.size === 0) return
    for (const cb of Array.from(set)) {
      try {
        cb(data)
      } catch { /* ignore listener errors */ }
    }
  }

  connect(): void {
    if (this.disposed || !this.supported) return
    this.started = true
    this.openSocket()
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer)
      this.pingTimer = null
    }
  }

  private openSocket(): void {
    if (this.disposed || !this.started || !this.supported) return
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return
    }
    this.clearTimers()

    let url = ''
    try {
      url = this.requireLan().eventsUrl()
    } catch {
      this.scheduleReconnect()
      return
    }
    if (!url) {
      this.scheduleReconnect()
      return
    }

    let socket: WebSocket
    try {
      socket = new WebSocket(url)
    } catch {
      this.scheduleReconnect()
      return
    }
    this.ws = socket

    socket.onopen = () => {
      if (this.ws !== socket || this.disposed) {
        socket.close()
        return
      }
      this.reconnectAttempt = 0
      this.setWsConnected(true)
      this.pingTimer = window.setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          try {
            this.ws.send(JSON.stringify({ type: 'ping' }))
          } catch { /* ignore send error */ }
        }
      }, 15000)
    }

    socket.onmessage = (ev) => {
      if (this.ws !== socket || this.disposed) return
      try {
        const parsed = JSON.parse(String(ev.data)) as { event?: string; data?: unknown }
        if (parsed && typeof parsed.event === 'string') {
          this.emit(parsed.event, parsed.data)
        }
      } catch {
        /* ignore malformed frame */
      }
    }

    socket.onclose = () => {
      if (this.ws === socket) this.ws = null
      if (this.pingTimer !== null) {
        window.clearInterval(this.pingTimer)
        this.pingTimer = null
      }
      this.setWsConnected(false)
      if (!this.disposed && this.started) {
        this.scheduleReconnect()
      }
    }

    socket.onerror = () => {
      try {
        socket.close()
      } catch { /* ignore */ }
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || !this.started || this.reconnectTimer !== null) return
    const base = Math.min(15000, 1000 * Math.pow(2, this.reconnectAttempt))
    const jitter = Math.floor(Math.random() * 350)
    this.reconnectAttempt = Math.min(this.reconnectAttempt + 1, 5)
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null
      this.openSocket()
    }, base + jitter)
  }

  dispose(): void {
    this.disposed = true
    this.started = false
    this.clearTimers()
    if (this.ws) {
      const s = this.ws
      this.ws = null
      try {
        s.onopen = null
        s.onmessage = null
        s.onclose = null
        s.onerror = null
        s.close()
      } catch { /* ignore */ }
    }
    this.setWsConnected(false)
    this.listeners.clear()
    this.connListeners.clear()
  }

  async getState(): Promise<LanStateSnapshot> {
    return (await this.requireLan().getState()) as LanStateSnapshot
  }

  async setProfile(
    value: LanProfilePatch
  ): Promise<{ ok: true; selfPeer: PeerInfo; muted: boolean; theme?: string }> {
    return (await this.requireLan().setProfile(value)) as {
      ok: true
      selfPeer: PeerInfo
      muted: boolean
      theme?: string
    }
  }

  async refreshPeers(): Promise<{ peers: PeerInfo[] }> {
    const res = (await this.requireLan().refreshPeers()) as { peers?: PeerInfo[] } | PeerInfo[]
    return { peers: Array.isArray(res) ? res : Array.isArray(res?.peers) ? res.peers : [] }
  }

  async probePeer(host: string, port?: number): Promise<{ peer: PeerInfo }> {
    const payload = typeof port === 'number' ? { host, port } : { host }
    return (await this.requireLan().probePeer(payload)) as { peer: PeerInfo }
  }

  async createRoom(gameKey: string, gameTitle: string, maxPlayers: number): Promise<{ room: RoomSnapshot }> {
    return (await this.requireLan().createRoom({ gameKey, gameTitle, maxPlayers })) as {
      room: RoomSnapshot
    }
  }

  async leaveRoom(): Promise<{ ok: true }> {
    return await this.requireLan().leaveRoom()
  }

  async invitePeer(peerId: string): Promise<{ invite: OutgoingInvite }> {
    return (await this.requireLan().invitePeer({ peerId })) as { invite: OutgoingInvite }
  }

  async cancelInvite(inviteId: string): Promise<{ ok: true }> {
    return await this.requireLan().cancelInvite({ inviteId })
  }

  async replyInvite(inviteId: string, decision: 'accept' | 'decline' | 'dnd'): Promise<ReplyInviteResult> {
    return (await this.requireLan().replyInvite({ inviteId, decision })) as ReplyInviteResult
  }

  async consumePendingJoin(): Promise<{ pendingJoin: PendingJoin | null; room?: RoomSnapshot | null }> {
    return (await this.requireLan().consumePendingJoin()) as {
      pendingJoin: PendingJoin | null
      room?: RoomSnapshot | null
    }
  }

  async fillWithAi(fill: boolean): Promise<{ room: RoomSnapshot }> {
    return (await this.requireLan().fillWithAi({ fill })) as { room: RoomSnapshot }
  }

  async startGame(initData?: unknown): Promise<{ room: RoomSnapshot }> {
    return (await this.requireLan().startGame({ initData })) as { room: RoomSnapshot }
  }

  async sendAction(
    actionType: string,
    payload: unknown
  ): Promise<{ ok: boolean; throttled?: boolean; bossControl?: BossControlState }> {
    return (await this.requireLan().sendAction({ actionType, payload })) as {
      ok: boolean
      throttled?: boolean
      bossControl?: BossControlState
    }
  }

  async endGame(reason?: string): Promise<{ room: RoomSnapshot }> {
    return (await this.requireLan().endGame(reason ? { reason } : {})) as { room: RoomSnapshot }
  }

  async resyncRound(
    roomId: string,
    roundId: number
  ): Promise<{ ok: boolean; mode?: 'host_emit' | 'guest_reconnect' | 'spectator_reconnect' | 'aborted'; reason?: string }> {
    const lan = this.requireLan()
    if (typeof lan.resyncRound !== 'function') {
      return { ok: false, reason: 'unsupported' }
    }
    return (await lan.resyncRound({ roomId, roundId })) as {
      ok: boolean
      mode?: 'host_emit' | 'guest_reconnect' | 'spectator_reconnect' | 'aborted'
      reason?: string
    }
  }

  get supportsSpectateAndRecords(): boolean {
    const lan = window.opsdeckPlugin?.lan
    return Boolean(
      lan &&
        typeof lan.spectateRoom === 'function' &&
        typeof lan.listMatchRecords === 'function' &&
        typeof lan.resumeMatch === 'function'
    )
  }

  async getPeerRoomInfo(host: string, port?: number): Promise<{ ok: boolean; room?: PeerRoomSummary | null; error?: string }> {
    const lan = this.requireLan()
    if (typeof lan.getPeerRoomInfo !== 'function') {
      return { ok: false, error: 'unsupported' }
    }
    try {
      const res = (await lan.getPeerRoomInfo(typeof port === 'number' ? { host, port } : { host })) as {
        room?: PeerRoomSummary | null
      }
      return { ok: true, room: res?.room ?? null }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async spectateRoom(params: {
    peerId?: string
    host?: string
    port?: number
    roomId?: string
  }): Promise<{ ok: boolean; room?: RoomSnapshot; error?: string }> {
    const lan = this.requireLan()
    if (typeof lan.spectateRoom !== 'function') {
      return { ok: false, error: '需升级桌面端以支持局域网观战' }
    }
    try {
      const res = (await lan.spectateRoom(params)) as { room?: RoomSnapshot }
      if (!res?.room) return { ok: false, error: '未收到房间快照' }
      return { ok: true, room: res.room }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async listMatchRecords(): Promise<{ ok: boolean; records: MatchRecordSummary[]; error?: string }> {
    const lan = this.requireLan()
    if (typeof lan.listMatchRecords !== 'function') {
      return { ok: false, records: [], error: 'unsupported' }
    }
    try {
      const res = (await lan.listMatchRecords()) as { records?: MatchRecordSummary[] }
      return { ok: true, records: Array.isArray(res?.records) ? res.records : [] }
    } catch (err) {
      return { ok: false, records: [], error: err instanceof Error ? err.message : String(err) }
    }
  }

  async resumeMatch(roomId: string): Promise<{ ok: boolean; room?: RoomSnapshot; mode?: string; error?: string }> {
    const lan = this.requireLan()
    if (typeof lan.resumeMatch !== 'function') {
      return { ok: false, error: '需升级桌面端以支持闪退重连恢复' }
    }
    try {
      const res = (await lan.resumeMatch({ roomId })) as { room?: RoomSnapshot; mode?: string }
      return { ok: true, room: res?.room, mode: res?.mode }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async deleteMatchRecord(roomId: string): Promise<{ ok: boolean; records: MatchRecordSummary[]; error?: string }> {
    const lan = this.requireLan()
    if (typeof lan.deleteMatchRecord !== 'function') {
      return { ok: false, records: [], error: 'unsupported' }
    }
    try {
      const res = (await lan.deleteMatchRecord({ roomId })) as { records?: MatchRecordSummary[] }
      return { ok: true, records: Array.isArray(res?.records) ? res.records : [] }
    } catch (err) {
      return { ok: false, records: [], error: err instanceof Error ? err.message : String(err) }
    }
  }

  get supportsLoans(): boolean {
    if (typeof window === 'undefined') return false
    const lan = window.opsdeckPlugin?.lan
    return Boolean(lan && typeof lan.getEconomyLedger === 'function' && typeof lan.requestLoan === 'function')
  }

  async getEconomyLedger(): Promise<{ ok: boolean; ledger?: EconomyLedgerSnapshot; error?: string }> {
    const lan = typeof window !== 'undefined' ? window.opsdeckPlugin?.lan : undefined
    if (!lan || typeof lan.getEconomyLedger !== 'function') {
      return { ok: false, error: 'unsupported' }
    }
    try {
      const res = (await lan.getEconomyLedger()) as { ledger?: EconomyLedgerSnapshot } | EconomyLedgerSnapshot
      const ledger = res && typeof res === 'object' && 'ledger' in res ? res.ledger : (res as EconomyLedgerSnapshot)
      return { ok: true, ledger }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async syncEconomyBalance(balance: number, completedMatchId?: string): Promise<{ ok: boolean; balance?: number; error?: string }> {
    const lan = typeof window !== 'undefined' ? window.opsdeckPlugin?.lan : undefined
    if (!lan || typeof lan.syncEconomyBalance !== 'function') {
      return { ok: false, error: 'unsupported' }
    }
    try {
      const res = (await lan.syncEconomyBalance({ balance, completedMatchId })) as { balance?: number }
      return { ok: true, balance: typeof res?.balance === 'number' ? res.balance : balance }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async requestLoan(params: {
    lenderPeerId: string
    lenderHost?: string
    lenderPort?: number
    amount: number
    note?: string
  }): Promise<{ ok: boolean; loan?: LoanRecord; error?: string }> {
    const lan = typeof window !== 'undefined' ? window.opsdeckPlugin?.lan : undefined
    if (!lan || typeof lan.requestLoan !== 'function') {
      return { ok: false, error: 'unsupported' }
    }
    try {
      const res = (await lan.requestLoan(params)) as { ok?: boolean; loan?: LoanRecord; error?: string }
      if (res?.ok === false) return { ok: false, error: res.error || '申请借款失败' }
      return { ok: true, loan: res?.loan }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async decideLoan(params: {
    loanId: string
    decision: 'approve' | 'reject'
    amount?: number
    repayMode?: LoanRepayMode
    repayDays?: number
    repayRounds?: number
    interestRate?: 0 | 5 | 10
  }): Promise<{ ok: boolean; loan?: LoanRecord; synced?: boolean; error?: string }> {
    const lan = typeof window !== 'undefined' ? window.opsdeckPlugin?.lan : undefined
    if (!lan || typeof lan.decideLoan !== 'function') {
      return { ok: false, error: 'unsupported' }
    }
    try {
      const res = (await lan.decideLoan(params)) as { ok?: boolean; loan?: LoanRecord; synced?: boolean; error?: string }
      if (res?.ok === false) return { ok: false, error: res.error || '审批借款失败' }
      return { ok: true, loan: res?.loan, synced: res?.synced }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async repayLoan(params: {
    loanId: string
    amount: number
  }): Promise<{ ok: boolean; loan?: LoanRecord; synced?: boolean; error?: string }> {
    const lan = typeof window !== 'undefined' ? window.opsdeckPlugin?.lan : undefined
    if (!lan || typeof lan.repayLoan !== 'function') {
      return { ok: false, error: 'unsupported' }
    }
    try {
      const res = (await lan.repayLoan(params)) as { ok?: boolean; loan?: LoanRecord; synced?: boolean; error?: string }
      if (res?.ok === false) return { ok: false, error: res.error || '还款失败' }
      return { ok: true, loan: res?.loan, synced: res?.synced }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async forgiveLoan(loanId: string): Promise<{ ok: boolean; loan?: LoanRecord; synced?: boolean; error?: string }> {
    const lan = typeof window !== 'undefined' ? window.opsdeckPlugin?.lan : undefined
    if (!lan || typeof lan.forgiveLoan !== 'function') {
      return { ok: false, error: 'unsupported' }
    }
    try {
      const res = (await lan.forgiveLoan({ loanId })) as { ok?: boolean; loan?: LoanRecord; synced?: boolean; error?: string }
      if (res?.ok === false) return { ok: false, error: res.error || '免除失败' }
      return { ok: true, loan: res?.loan, synced: res?.synced }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async extendLoan(params: {
    loanId: string
    extraDays?: number
    extraRounds?: number
  }): Promise<{ ok: boolean; loan?: LoanRecord; synced?: boolean; error?: string }> {
    const lan = typeof window !== 'undefined' ? window.opsdeckPlugin?.lan : undefined
    if (!lan || typeof lan.extendLoan !== 'function') {
      return { ok: false, error: 'unsupported' }
    }
    try {
      const res = (await lan.extendLoan(params)) as { ok?: boolean; loan?: LoanRecord; synced?: boolean; error?: string }
      if (res?.ok === false) return { ok: false, error: res.error || '展期失败' }
      return { ok: true, loan: res?.loan, synced: res?.synced }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  async setBackgroundEnabled(enabled: boolean): Promise<{ ok: true; enabled: boolean }> {
    return await this.requireLan().setBackgroundEnabled({ enabled })
  }

  async dismissFirewallHint(): Promise<{ ok: true }> {
    return await this.requireLan().dismissFirewallHint()
  }

  async getInvite(): Promise<{ invite: IncomingInvite | null }> {
    const res = (await this.requireLan().getInvite()) as { invite?: IncomingInvite | null }
    return { invite: res?.invite ?? null }
  }
}
