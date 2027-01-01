declare interface LanPresenceProfilePatch {
  nickname?: string;
  status?: 'idle' | 'in_game' | 'dnd' | 'stealth';
  gameKey?: string | null;
  muted?: boolean;
  theme?: string;
}

declare interface OpsdeckPluginLanApi {
  getState(): Promise<unknown>;
  setProfile(value: LanPresenceProfilePatch): Promise<unknown>;
  refreshPeers(): Promise<unknown>;
  probePeer(value: { host: string; port?: number }): Promise<unknown>;
  createRoom(value: { gameKey: string; gameTitle: string; maxPlayers: number }): Promise<unknown>;
  leaveRoom(): Promise<{ ok: true }>;
  invitePeer(value: { peerId: string }): Promise<unknown>;
  cancelInvite(value: { inviteId: string }): Promise<{ ok: true }>;
  replyInvite(value: { inviteId: string; decision: 'accept' | 'decline' | 'dnd' }): Promise<unknown>;
  consumePendingJoin(): Promise<unknown>;
  fillWithAi(value: { fill: boolean }): Promise<unknown>;
  startGame(value: { initData?: unknown }): Promise<unknown>;
  sendAction(value: { actionType: string; payload: unknown }): Promise<{ ok: boolean }>;
  endGame(value?: { reason?: string }): Promise<unknown>;
  resyncRound?(value: { roomId: string; roundId: number }): Promise<unknown>;
  spectateRoom?(value: { peerId?: string; host?: string; port?: number; roomId?: string }): Promise<unknown>;
  getPeerRoomInfo?(value: { host: string; port?: number }): Promise<unknown>;
  listMatchRecords?(): Promise<unknown>;
  resumeMatch?(value: { roomId: string }): Promise<unknown>;
  deleteMatchRecord?(value: { roomId: string }): Promise<unknown>;
  getEconomyLedger?(): Promise<unknown>;
  syncEconomyBalance?(value: { balance: number; completedMatchId?: string }): Promise<unknown>;
  requestLoan?(value: {
    lenderPeerId: string;
    lenderHost?: string;
    lenderPort?: number;
    amount: number;
    note?: string;
  }): Promise<unknown>;
  decideLoan?(value: {
    loanId: string;
    decision: 'approve' | 'reject';
    amount?: number;
    repayMode?: 'days' | 'rounds';
    repayDays?: number;
    repayRounds?: number;
    interestRate?: 0 | 5 | 10;
  }): Promise<unknown>;
  repayLoan?(value: { loanId: string; amount: number }): Promise<unknown>;
  forgiveLoan?(value: { loanId: string }): Promise<unknown>;
  extendLoan?(value: { loanId: string; extraDays?: number; extraRounds?: number }): Promise<unknown>;
  setBackgroundEnabled(value: { enabled: boolean }): Promise<{ ok: true; enabled: boolean }>;
  dismissFirewallHint(): Promise<{ ok: true }>;
  getInvite(): Promise<unknown>;
  eventsUrl(): string;
}

declare type PackState = 'not_installed' | 'downloading' | 'verifying' | 'extracting' | 'installed' | 'error';

declare interface PackStatus {
  packId: string;
  state: PackState;
  installedVersion: string | null;
  entryUrl: string | null;
  sourceUrl: string | null;
  effectiveSourceUrl: string | null;
  sourceOrigin: 'custom' | 'server_default' | 'none';
  availableVersion: string | null;
  downloadedBytes: number;
  totalBytes: number;
  extractedFiles: number;
  totalFiles: number;
  installedBytes: number;
  error: string | null;
  updatedAt: number | null;
}

declare interface OpsdeckPluginPacksApi {
  list(): Promise<{ packs: PackStatus[] }>;
  status(packId: string): Promise<PackStatus>;
  setSource(packId: string, url: string | null): Promise<PackStatus>;
  install(packId: string, url?: string): Promise<PackStatus>;
  cancel(packId: string): Promise<{ ok: true }>;
  remove(packId: string): Promise<{ ok: true }>;
}

declare type CloudArcadeAction =
  | 'bootstrap'
  | 'init'
  | 'migrate'
  | 'checkin'
  | 'matchStart'
  | 'matchSettle'
  | 'coopStage'
  | 'redeemHelper'
  | 'undo'
  | 'loans'
  | 'directory'
  | 'requestLoan'
  | 'decideLoan'
  | 'repayLoan'
  | 'extendLoan'
  | 'forgiveLoan'
  | 'leaderboard';

declare interface OpsdeckCloudUser {
  id: string;
  username: string;
  displayName: string;
  avatar?: string;
}

declare interface OpsdeckCloudStatus {
  supported: boolean;
  loggedIn: boolean;
  officialProfile?: boolean;
  unreachable?: boolean;
  serverOrigin: string | null;
  user: OpsdeckCloudUser | null;
  reason?: string;
}

declare interface OpsdeckCloudSaveMeta {
  slot: string;
  revision: number;
  rawBytes: number;
  sha256: string;
  migratedFromLocal: boolean;
  updatedAt: number;
}

declare interface OpsdeckCloudSaveGetResult {
  exists: boolean;
  slot?: string;
  data?: unknown;
  revision?: number;
  rawBytes?: number;
  sha256?: string;
  migratedFromLocal?: boolean;
  updatedAt?: number;
}

declare interface OpsdeckCloudSavePutResult {
  ok: boolean;
  conflict?: boolean;
  slot?: string;
  revision?: number;
  rawBytes?: number;
  sha256?: string;
  migratedFromLocal?: boolean;
  updatedAt?: number;
  currentRevision?: number;
  currentUpdatedAt?: number;
  currentSha256?: string;
  error?: string;
}

declare interface OpsdeckPluginCloudApi {
  status(): Promise<OpsdeckCloudStatus>;
  listSaves(): Promise<{ saves: OpsdeckCloudSaveMeta[] }>;
  getSave(slot: string): Promise<OpsdeckCloudSaveGetResult>;
  putSave(
    slot: string,
    data: unknown,
    opts?: { expectedRevision?: number | null; migratedFromLocal?: boolean }
  ): Promise<OpsdeckCloudSavePutResult>;
  deleteSave(slot: string): Promise<{ ok: true }>;
  arcade(action: CloudArcadeAction, payload?: Record<string, unknown>): Promise<any>;
  cacheGet(key: string): Promise<unknown>;
  cacheSet(key: string, data: unknown): Promise<unknown>;
  cacheRemove(key: string): Promise<unknown>;
  legacyClaimStatus(): Promise<{ claimed: boolean; claimedByCurrent?: boolean; claimedAt?: number }>;
  claimLegacy(): Promise<{ ok: boolean; alreadyClaimed?: boolean; claimedByCurrent?: boolean }>;
}

declare interface OpsdeckPluginV2 {
  apiVersion: 2;
  storage?: {
    get(key: string): Promise<unknown>;
    set(key: string, data: unknown): Promise<unknown>;
    remove(key: string): Promise<unknown>;
  };
  window?: {
    control(op: 'drag' | 'minimize' | 'maximize' | 'close', extra?: Record<string, unknown>): Promise<unknown>;
    open(windowId: string): Promise<unknown>;
  };
  theme?: {
    set(theme: 'dark' | 'light'): Promise<unknown>;
  };
  lan?: OpsdeckPluginLanApi;
  packs?: OpsdeckPluginPacksApi;
  cloud?: OpsdeckPluginCloudApi;
}

interface Window {
  opsdeckPlugin?: OpsdeckPluginV2;
}
