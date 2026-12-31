#!/usr/bin/env node
/**
 * 斗地主（Midnight-Parlor / 庭院小憩 V2.0.0）离线资源包构建脚本（开源、跨平台、零额外 npm 依赖）。
 *
 * 版权与自托管边界说明：
 * - 本脚本仅作为离线构建工具提供，仓库内不包含任何受版权保护的游戏素材、音频、图片或构建产物。
 * - 上游 Midnight-Parlor 采用 MPL-2.0 协议；构建产物会在 dist/ 根目录保留 LICENSE-Midnight-Parlor.txt。
 * - 使用者需自行从上游公开仓库或本地合法副本构建，并仅在符合当地法规与授权边界的前提下自托管使用。
 * - 脚本不包含任何私有服务器地址、凭据或硬编码代理；如需代理，请通过标准 HTTP_PROXY / HTTPS_PROXY 环境变量传入。
 *
 * 输出格式：
 * - 无压缩 STORED ZIP（compression method == 0），与 scripts/build-pvz-pack.mjs 及 scripts/plugin-format-v2.cjs
 *   使用同一标准 ZIP32 结构与 IEEE CRC32 算法，无需系统 zip 工具，宿主端可直接按偏移校验解压。
 * - manifest.json（schemaVersion: 1），含 packId、version、entry、file、size、sha256、fileCount。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const DEFAULT_REPO = 'https://github.com/Forever-XK/Midnight-Parlor.git';
const DEFAULT_REF = '7aad597';
const DEFAULT_MIRROR = 'https://gh-proxy.com/';
const DEFAULT_PACK_ID = 'ddz';
const PACK_PATCH_REV = 'r2';
const TEXT_EXT_RE = /\.(?:cjs|mjs|js|json|css|html|svg|txt|ts|map)$/i;
const ZIP32_MAX_ENTRIES = 0xffff;
const ZIP32_MAX_OFFSET = 0xffffffff;
const MAX_PACK_SIZE = 1_073_741_824; // 与宿主 plugin_packs.rs 保持一致（1 GiB）
const MAX_PACK_FILES = 10_000;       // 与宿主 plugin_packs.rs 保持一致
const IO_CHUNK_BYTES = 1024 * 1024;
const RESERVED_WIN_NAME_RE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;
const VALID_PACK_ID_RE = /^[a-z][a-z0-9-]{0,39}$/;

// 预生成 IEEE 802.3 CRC32 查找表（多项式 0xedb88320，与 plugin-format-v2.cjs 一致）。
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32Update(crc, buf, length = buf.length) {
  let c = crc >>> 0;
  for (let i = 0; i < length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return c >>> 0;
}

function crc32Buffer(buf) {
  return (crc32Update(0xffffffff, buf, buf.length) ^ 0xffffffff) >>> 0;
}

function printHelp() {
  console.log(`用法：
  node scripts/build-ddz-pack.mjs [选项]

说明：
  从上游 Midnight-Parlor 仓库（或本地已有克隆）复制源码至临时暂存目录（不会修改原目录），
  将服务端引擎替换为纯前端 TypeScript 实现，完整保留全部 public/ 与 Sound/ 音画资源（1:1），
  移除牌桌水印与外网依赖，注入宿主 postMessage 桥接（含记牌器解锁、云豆结算、本地+局域网榜单、
  Option A 房主权威联机、观战、暂停/静音/隐身控制、断线重放恢复），最终构建并打包为
  无压缩 STORED ZIP 与 manifest.json。

选项：
  --repo <url>          上游 Git 仓库地址（默认：${DEFAULT_REPO}）
  --ref <ref>           分支、标签或提交哈希（默认：${DEFAULT_REF}）
  --mirror <prefix>     GitHub 加速镜像前缀（默认：${DEFAULT_MIRROR}，失败自动回退直连）
  --no-mirror           禁用镜像，直接访问 --repo
  --source-dir <path>   使用本地已有的上游仓库副本（跳过克隆，且不会修改原目录）
  --work-dir <path>     临时克隆/暂存构建目录（默认：系统临时目录）
  --out-dir <path>      产物输出目录（默认：./ddz-pack-out）
  --version <ver>       指定版本号（默认按 package.json 版本与上游提交哈希生成 2.0.0-<shortSha>）
  --pack-id <id>        资源包标识（默认：${DEFAULT_PACK_ID}，需符合 ^[a-z][a-z0-9-]{0,39}$）
  --strict-csp          若 JS/MJS 扫描命中 new Function(/eval(/WebAssembly 则中止打包
  --skip-tsc            跳过 tsc --noEmit 类型检查
  -h, --help            显示本帮助信息

示例：
  node scripts/build-ddz-pack.mjs --out-dir ./ddz-pack-out
  node scripts/build-ddz-pack.mjs --source-dir /path/to/Midnight-Parlor --work-dir /tmp/ddz-work --out-dir ./ddz-pack-out --strict-csp
  node scripts/build-ddz-pack.mjs --no-mirror --ref ${DEFAULT_REF} --out-dir ./ddz-pack-out

代理说明：
  如需经由本地代理下载，请在执行命令前于当前进程设置 HTTP_PROXY / HTTPS_PROXY 环境变量。
`);
}

function sanitizeId(raw, label) {
  const value = String(raw || '').trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!value || value === '.' || value === '..') {
    throw new Error(`${label} 无效：${raw}`);
  }
  return value;
}

function sanitizePackId(raw) {
  const value = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!VALID_PACK_ID_RE.test(value)) {
    throw new Error(`pack-id 无效：${raw}（必须匹配 ^[a-z][a-z0-9-]{0,39}$）`);
  }
  return value;
}

function parseArgs(argv) {
  const opts = {
    repo: DEFAULT_REPO,
    ref: DEFAULT_REF,
    mirror: DEFAULT_MIRROR,
    useMirror: true,
    sourceDir: '',
    workDir: '',
    outDir: path.resolve('ddz-pack-out'),
    version: '',
    packId: DEFAULT_PACK_ID,
    strictCsp: false,
    skipTsc: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`参数 ${arg} 缺少取值`);
      return argv[++i];
    };
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--repo') opts.repo = next();
    else if (arg === '--ref') opts.ref = next();
    else if (arg === '--mirror') {
      opts.mirror = next();
      opts.useMirror = Boolean(opts.mirror);
    } else if (arg === '--no-mirror') opts.useMirror = false;
    else if (arg === '--source-dir') opts.sourceDir = path.resolve(next());
    else if (arg === '--work-dir') opts.workDir = path.resolve(next());
    else if (arg === '--out-dir') opts.outDir = path.resolve(next());
    else if (arg === '--version') opts.version = next();
    else if (arg === '--pack-id') opts.packId = next();
    else if (arg === '--strict-csp') opts.strictCsp = true;
    else if (arg === '--skip-tsc') opts.skipTsc = true;
    else throw new Error(`未知参数：${arg}（使用 --help 查看说明）`);
  }

  if (opts.help) return opts;
  opts.packId = sanitizePackId(opts.packId);
  if (opts.version) opts.version = sanitizeId(opts.version, 'version');
  if (!opts.sourceDir && !opts.repo) throw new Error('必须提供 --repo 或 --source-dir');
  return opts;
}

function run(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    cwd: options.cwd,
    env: options.env ? { ...process.env, ...options.env } : process.env,
    shell: false,
  });
  if (res.error) throw res.error;
  if (options.allowFail) return res;
  if (res.status !== 0) {
    const detail = options.capture ? `\n${(res.stderr || res.stdout || '').trim()}` : '';
    throw new Error(`命令执行失败 (${res.status}): ${cmd} ${args.join(' ')}${detail}`);
  }
  return res;
}

function runShellCommand(commandLine, options = {}) {
  if (process.platform === 'win32') {
    return run('cmd.exe', ['/d', '/s', '/c', commandLine], options);
  }
  return run('/bin/sh', ['-c', commandLine], options);
}

function removeDirSafe(dir) {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function normalizeMirrorPrefix(mirror) {
  const trimmed = String(mirror || '').trim();
  if (!trimmed) return '';
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

function isCommitSha(ref) {
  return /^[0-9a-f]{7,40}$/i.test(ref);
}

function cloneRepo(repoUrl, ref, destDir) {
  removeDirSafe(destDir);
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  if (!isCommitSha(ref)) {
    run('git', ['clone', '--depth', '1', '--branch', ref, repoUrl, destDir]);
  } else {
    run('git', ['clone', '--no-checkout', repoUrl, destDir]);
    run('git', ['-C', destDir, 'fetch', '--depth', '1', 'origin', ref]);
    run('git', ['-C', destDir, 'checkout', ref]);
  }
}

function acquireSource(opts, workDir) {
  if (opts.sourceDir) {
    if (!fs.existsSync(opts.sourceDir) || !fs.statSync(opts.sourceDir).isDirectory()) {
      throw new Error(`--source-dir 不存在或不是目录：${opts.sourceDir}`);
    }
    console.log(`[info] 使用本地源码目录：${opts.sourceDir}`);
    return opts.sourceDir;
  }

  const cloneDir = path.join(workDir, 'upstream-src');
  const candidates = [];
  if (opts.useMirror) {
    const prefix = normalizeMirrorPrefix(opts.mirror);
    if (prefix) candidates.push(`${prefix}${opts.repo}`);
  }
  candidates.push(opts.repo);

  let lastErr = null;
  for (const url of candidates) {
    console.log(`[info] 正在拉取上游仓库：${url} (${opts.ref})`);
    try {
      cloneRepo(url, opts.ref, cloneDir);
      return cloneDir;
    } catch (err) {
      lastErr = err;
      console.warn(`[warn] 拉取失败：${url} -> ${err.message}`);
      removeDirSafe(cloneDir);
    }
  }
  throw new Error(`无法拉取上游仓库：${lastErr ? lastErr.message : '未知错误'}`);
}

function deriveVersion(sourceDir, explicitVersion) {
  if (explicitVersion) return explicitVersion;
  let baseVersion = '2.0.0';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(sourceDir, 'package.json'), 'utf8'));
    if (typeof pkg.version === 'string' && pkg.version.trim()) {
      baseVersion = pkg.version.trim();
    }
  } catch { /* ignore */ }
  const res = run('git', ['-C', sourceDir, 'rev-parse', '--short=7', 'HEAD'], { capture: true, allowFail: true });
  if (res.status === 0) {
    const sha = (res.stdout || '').trim();
    if (sha) return sanitizeId(`${baseVersion}-${sha}-${PACK_PATCH_REV}`, 'version');
  }
  const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return sanitizeId(`${baseVersion}-${dateTag}-${PACK_PATCH_REV}`, 'version');
}

function shouldSkipSourcePath(relPosix) {
  if (!relPosix) return false;
  const parts = relPosix.split('/');
  const top = parts[0];
  if (
    top === '.git' ||
    top === 'node_modules' ||
    top === 'dist' ||
    top === 'dist-electron' ||
    top === 'release' ||
    top === 'electron'
  ) {
    return true;
  }
  if (
    relPosix === 'api/multi' || relPosix.startsWith('api/multi/') ||
    relPosix === 'api/routes' || relPosix.startsWith('api/routes/') ||
    relPosix === 'api/ws' || relPosix.startsWith('api/ws/') ||
    relPosix === 'api/data' || relPosix.startsWith('api/data/') ||
    relPosix === 'api/app.ts' ||
    relPosix === 'api/server.ts'
  ) {
    return true;
  }
  if (parts.some(p => p === '.DS_Store' || p === 'Thumbs.db')) return true;
  return false;
}

function copyDdzStage(sourceDir, stageDir) {
  removeDirSafe(stageDir);
  fs.mkdirSync(stageDir, { recursive: true });

  function walkCopy(rel) {
    const absSrc = rel ? path.join(sourceDir, rel) : sourceDir;
    const stat = fs.lstatSync(absSrc);
    if (stat.isSymbolicLink()) return;

    const relPosix = rel ? rel.split(path.sep).join('/') : '';
    if (shouldSkipSourcePath(relPosix)) return;

    const absDst = rel ? path.join(stageDir, rel) : stageDir;
    if (stat.isDirectory()) {
      fs.mkdirSync(absDst, { recursive: true });
      for (const name of fs.readdirSync(absSrc)) {
        walkCopy(rel ? path.join(rel, name) : name);
      }
    } else if (stat.isFile()) {
      fs.mkdirSync(path.dirname(absDst), { recursive: true });
      fs.copyFileSync(absSrc, absDst);
    }
  }

  walkCopy('');
  const pkgPath = path.join(stageDir, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`源码目录缺少 package.json：${sourceDir}`);
  }
}

function replaceExact(content, target, replacement, fileLabel) {
  if (!content.includes(target)) {
    throw new Error(`补丁定位失败（${fileLabel}）：未找到预期片段：\n${target.slice(0, 220)}`);
  }
  return content.replace(target, replacement);
}

function writeStageFile(stageDir, relPosix, content) {
  const abs = path.join(stageDir, ...relPosix.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
}

function readStageFile(stageDir, relPosix) {
  const abs = path.join(stageDir, ...relPosix.split('/'));
  if (!fs.existsSync(abs)) {
    throw new Error(`暂存目录缺少预期文件：${relPosix}`);
  }
  return fs.readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');
}

// ======================= 新增纯前端桥接与联机主机模块 =======================

const BROWSER_STATS_STORE_TS = `// 浏览器纯前端兼容桩：替代原 Node 文件版 api/game/statsStore.ts（零 fs/path/url 依赖）。
import type { Stats, Role, LeaderboardEntry } from '@shared/types';

const DEFAULT_STATS: Stats = {
  gamesPlayed: 0,
  wins: 0,
  losses: 0,
  landlordWins: 0,
  landlordGames: 0,
  peasantWins: 0,
  peasantGames: 0,
  currentStreak: 0,
  maxStreak: 0,
  history: [],
};

const users = new Map<string, Stats>();

function normalizeUser(user?: string): string {
  const name = String(user ?? '').trim().slice(0, 12);
  return name || '玩家';
}

export function getStats(user?: string): Stats {
  const saved = users.get(normalizeUser(user));
  return { ...DEFAULT_STATS, ...saved, history: [...(saved?.history ?? [])] };
}

export function registerUser(user: string): void {
  const name = normalizeUser(user);
  if (!users.has(name)) {
    users.set(name, { ...DEFAULT_STATS, history: [] });
  }
}

export function getLeaderboard(): LeaderboardEntry[] {
  return [...users.entries()].map(([username, stats]) => ({
    username,
    gamesPlayed: stats.gamesPlayed,
    wins: stats.wins,
    winRate: stats.gamesPlayed > 0 ? stats.wins / stats.gamesPlayed : 0,
  }));
}

export function recordGame(user: string | undefined, role: Role, won: boolean, score: number): Stats {
  const name = normalizeUser(user);
  const saved = users.get(name);
  const stats: Stats = { ...DEFAULT_STATS, ...saved, history: [...(saved?.history ?? [])] };
  stats.gamesPlayed++;
  if (role === 'landlord') stats.landlordGames++;
  else stats.peasantGames++;
  if (won) {
    stats.wins++;
    if (role === 'landlord') stats.landlordWins++;
    else stats.peasantWins++;
    stats.currentStreak++;
    if (stats.currentStreak > stats.maxStreak) stats.maxStreak = stats.currentStreak;
  } else {
    stats.losses++;
    stats.currentStreak = 0;
  }
  stats.history.unshift({ date: new Date().toISOString(), role, won, score });
  if (stats.history.length > 50) stats.history = stats.history.slice(0, 50);
  users.set(name, stats);
  return stats;
}
`;

const OPSDECK_BRIDGE_TS = `// OpsDeck 宿主 postMessage 桥接与共享状态存储（packId: 'ddz'）。
// 独立预览（不在 iframe 中）时优雅降级为纯单机模式，不报错、不阻塞。
import { create } from 'zustand';
import type { Difficulty, GameMode, GameState, Seat } from '@shared/types';
import { useThemeStore } from '@/store/themeStore';
import { useUserStore } from '@/store/userStore';
import { sound } from '@/lib/soundManager';

export const PACK_ID = 'ddz' as const;
export const PACK_VERSION = '2.0.0';

export interface DdzControlState {
  paused: boolean;
  muted: boolean;
  stealth: boolean;
  theme?: string;
}

export interface DdzEconomySnapshot {
  balance: number;
  isInDebt: boolean;
  hasOverdueLoan: boolean;
  dailySoloEarned: number;
  dailySoloCap: number;
  dailySoloRemaining: number;
  tracker: {
    active: boolean;
    permanent: boolean;
    expiresAt: number;
    roundPasses: number;
    wins: number;
    unlockWins: number;
    balance: number;
    unlockBalance: number;
    costs: { round: number; day: number; week: number };
  };
}

export interface DdzLeaderboardEntry {
  id: string;
  name: string;
  source: 'self' | 'lan_room' | 'lan_peer';
  sourceLabel?: string;
  isSelf?: boolean;
  wins: number | null;
  losses: number | null;
  draws: number | null;
  gamesPlayed: number | null;
  winRate: number | null;
  bestScore: number | null;
  balance?: number | null;
  statusLabel?: string;
  online?: boolean;
  seat?: number;
  role?: string;
  isAi?: boolean;
}

export interface DdzMatchResultAck {
  matchKey: string;
  beanDelta: number;
  balanceAfter: number;
  unlockedAchievements: Array<{ id: string; title: string; reward: number }>;
  newlyUnlockedFeatures: string[];
  dailySoloRemaining: number;
  role: 'landlord' | 'peasant';
  isOnline: boolean;
}

export interface DdzHostStats {
  gamesPlayed?: number;
  wins?: number;
  losses?: number;
}

export interface DdzOnlineSeatConfig {
  seat?: number;
  kind?: string;
  type?: string;
  name?: string | null;
  peerId?: string | null;
  isHuman?: boolean;
  isAi?: boolean;
  isBot?: boolean;
}

export interface DdzOnlineConfig {
  mode?: GameMode;
  difficulty?: Difficulty;
  seats?: Array<DdzOnlineSeatConfig | string | null>;
}

export interface DdzInitMessage {
  mode: 'solo' | 'online';
  myName?: string;
  myRole?: 'host' | 'guest' | 'spectator';
  mySeat?: number;
  roomId?: string | null;
  roomCode?: string | null;
  roundId?: string | number | null;
  players?: any[];
  isSpectator?: boolean;
  inRecoveredReplay?: boolean;
  onlineConfig?: DdzOnlineConfig | null;
  initData?: unknown;
  control?: Partial<DdzControlState>;
  economy?: DdzEconomySnapshot | null;
  stats?: DdzHostStats | null;
  leaderboard?: DdzLeaderboardEntry[];
}

export interface DdzLanIncomingMessage {
  actionType: 'ddz_intent' | 'ddz_event' | 'ddz_chat';
  fromPeerId?: string;
  fromSeat?: number;
  payload: any;
  seq?: number;
  roundId?: string | number | null;
  ts?: number;
  replayed?: boolean;
}

export interface DdzLanIntentPayload {
  actionId: string;
  seat: number;
  kind: 'bid' | 'menzhua' | 'play' | 'pass';
  bid?: number;
  choice?: 'menzhua' | 'kanpai';
  cards?: any[];
  playType?: string;
  mainRank?: number;
}

export interface DdzLanEventPayload {
  dealNumber: number;
  event: {
    action: 'init' | 'turn' | 'redeal' | 'reveal' | 'bid' | 'menzhua' | 'play' | 'pass';
    seat?: number;
    value?: unknown;
    delay?: number;
  };
  state: GameState;
}

export function isEmbedded(): boolean {
  try {
    return typeof window !== 'undefined' && window.parent !== window;
  } catch {
    return false;
  }
}

export interface OpsDeckState {
  embedded: boolean;
  initialized: boolean;
  mode: 'solo' | 'online';
  myName: string;
  myRole: 'host' | 'guest' | 'spectator';
  mySeat: Seat;
  roomId: string | null;
  roomCode: string | null;
  roundId: string | number | null;
  players: any[];
  isSpectator: boolean;
  inRecoveredReplay: boolean;
  onlineConfig: DdzOnlineConfig | null;
  control: DdzControlState;
  economy: DdzEconomySnapshot | null;
  hostStats: DdzHostStats | null;
  leaderboard: DdzLeaderboardEntry[];
  lastAck: DdzMatchResultAck | null;
  acksByMatchKey: Record<string, DdzMatchResultAck>;
  setControl: (partial: Partial<DdzControlState>) => void;
  setEconomy: (economy: DdzEconomySnapshot | null) => void;
  setLeaderboard: (entries: DdzLeaderboardEntry[]) => void;
  setRecoveredReplay: (active: boolean) => void;
  recordAck: (ack: DdzMatchResultAck) => void;
  resetOnlineMeta: () => void;
}

export const useOpsDeckStore = create<OpsDeckState>((set) => ({
  embedded: isEmbedded(),
  initialized: false,
  mode: 'solo',
  myName: '',
  myRole: 'host',
  mySeat: 0,
  roomId: null,
  roomCode: null,
  roundId: null,
  players: [],
  isSpectator: false,
  inRecoveredReplay: false,
  onlineConfig: null,
  control: { paused: false, muted: false, stealth: false },
  economy: null,
  hostStats: null,
  leaderboard: [],
  lastAck: null,
  acksByMatchKey: {},
  setControl: (partial) => set((s) => ({ control: { ...s.control, ...partial } })),
  setEconomy: (economy) => set({ economy }),
  setLeaderboard: (leaderboard) => set({ leaderboard }),
  setRecoveredReplay: (inRecoveredReplay) => set({ inRecoveredReplay }),
  recordAck: (ack) => set((s) => ({
    lastAck: ack,
    acksByMatchKey: { ...s.acksByMatchKey, [ack.matchKey]: ack },
  })),
  resetOnlineMeta: () => set({
    mode: 'solo',
    myRole: 'host',
    mySeat: 0,
    roomId: null,
    roomCode: null,
    roundId: null,
    players: [],
    isSpectator: false,
    inRecoveredReplay: false,
    onlineConfig: null,
  }),
}));

function postToParent(type: string, extra: Record<string, unknown> = {}): void {
  if (!isEmbedded()) return;
  try {
    window.parent.postMessage({ packId: PACK_ID, type, ...extra }, window.location.origin);
  } catch { /* ignore */ }
}

export function sendReady(): void {
  postToParent('ddz:ready', { version: PACK_VERSION });
}
export function sendPauseSupport(supported = true): void {
  postToParent('ddz:pause-support', { supported });
}
export function sendMatchStart(matchKey: string, dealKey: string, isOnline: boolean): void {
  postToParent('ddz:match-start', { matchKey, dealKey, isOnline });
}
export function sendRequestUnlockTracker(): void {
  postToParent('ddz:request-unlock-tracker', {});
}
export function sendMatchResult(payload: {
  matchKey: string;
  outcome: 'win' | 'loss' | 'draw';
  score: number;
  multiplier: number;
  difficulty: 'casual' | 'standard' | 'master';
  role: 'landlord' | 'peasant';
  isOnline: boolean;
  gameMode: string;
}): void {
  postToParent('ddz:match-result', payload);
}
export function sendOpenLanLobby(preferredMode?: string, preferredDifficulty?: string): void {
  postToParent('ddz:open-lan-lobby', { preferredMode, preferredDifficulty });
}
export function sendRequestLeaderboard(): void {
  postToParent('ddz:request-leaderboard', {});
}
export function sendStatsUpdate(patch: { gamesPlayed?: number; wins?: number; losses?: number }): void {
  postToParent('ddz:stats-update', patch);
}
export function sendLanIntent(payload: DdzLanIntentPayload): void {
  postToParent('ddz:lan-intent', { payload });
}
export function sendLanEvent(payload: DdzLanEventPayload): void {
  postToParent('ddz:lan-event', { payload });
}
export function sendLanChat(voiceIndex: number): void {
  postToParent('ddz:lan-chat', { voiceIndex });
}
export function sendLeaveRoom(): void {
  postToParent('ddz:leave-room', {});
}
export function sendRestartOnline(): void {
  postToParent('ddz:restart-online', {});
}

// 回调钩子：避免模块循环依赖（由 gameStore / ddzLanHost / App 注册）。
interface BridgeHandlers {
  onInit?: (msg: DdzInitMessage) => void;
  onLanIncoming?: (msg: DdzLanIncomingMessage) => void;
  onReplayDone?: () => void;
  onControl?: (control: DdzControlState) => void;
  onNavigate?: (path: string) => void;
}
const handlers: BridgeHandlers = {};
let pendingOnlineNavigate = false;
let initializedListener = false;
let sentReady = false;

export function registerBridgeHandlers(partial: Partial<BridgeHandlers>): void {
  Object.assign(handlers, partial);
  if (partial.onNavigate && pendingOnlineNavigate) {
    pendingOnlineNavigate = false;
    partial.onNavigate('/game');
  }
}

export function requestNavigate(path: string): void {
  if (handlers.onNavigate) {
    handlers.onNavigate(path);
  } else if (path === '/game') {
    pendingOnlineNavigate = true;
  }
}

function applyControl(partial?: Partial<DdzControlState>): void {
  if (!partial) return;
  useOpsDeckStore.getState().setControl(partial);
  const next = useOpsDeckStore.getState().control;
  const suppressed = Boolean(next.paused || next.muted || next.stealth);
  sound.setHostSuppressed(suppressed);
  if (next.theme === 'light' || next.theme === 'dark') {
    useThemeStore.getState().setTheme(next.theme);
  }
  handlers.onControl?.(next);
}

/** 暂停感知等待：在宿主 paused 或 stealth 期间冻结计时，aborted() 返回 true 时提前结束。 */
export function waitPausable(ms: number, aborted?: () => boolean): Promise<boolean> {
  const target = Math.max(0, ms);
  if (target === 0) {
    return Promise.resolve(!(aborted && aborted()));
  }
  return new Promise((resolve) => {
    let elapsed = 0;
    let lastTick = Date.now();
    const timer = setInterval(() => {
      if (aborted && aborted()) {
        clearInterval(timer);
        resolve(false);
        return;
      }
      const now = Date.now();
      const ctrl = useOpsDeckStore.getState().control;
      if (!ctrl.paused && !ctrl.stealth) {
        elapsed += Math.min(250, Math.max(0, now - lastTick));
      }
      lastTick = now;
      if (elapsed >= target) {
        clearInterval(timer);
        resolve(true);
      }
    }, 50);
  });
}

function normalizeSeat(raw: unknown): Seat {
  if (raw === 1 || raw === 2) return raw;
  return 0;
}

function handleMessage(e: MessageEvent): void {
  if (!isEmbedded()) return;
  if (e.source !== window.parent) return;
  if (e.origin !== window.location.origin) return;
  const msg = e.data;
  if (!msg || typeof msg !== 'object' || msg.packId !== PACK_ID) return;

  switch (msg.type) {
    case 'ddz:init': {
      const initMsg = msg as DdzInitMessage;
      const isSpectator = Boolean(initMsg.isSpectator || initMsg.myRole === 'spectator');
      const myRole = isSpectator ? 'spectator' : (initMsg.myRole === 'guest' ? 'guest' : 'host');
      const mySeat = isSpectator ? 0 : normalizeSeat(initMsg.mySeat);
      const myName = typeof initMsg.myName === 'string' ? initMsg.myName.trim().slice(0, 12) : '';
      if (myName) {
        useUserStore.getState().syncHostUsername(myName);
      }
      useOpsDeckStore.setState({
        embedded: true,
        initialized: true,
        mode: initMsg.mode === 'online' ? 'online' : 'solo',
        myName,
        myRole,
        mySeat,
        roomId: initMsg.roomId ?? null,
        roomCode: initMsg.roomCode ?? null,
        roundId: initMsg.roundId ?? null,
        players: Array.isArray(initMsg.players) ? initMsg.players : [],
        isSpectator,
        inRecoveredReplay: Boolean(initMsg.inRecoveredReplay),
        onlineConfig: initMsg.onlineConfig ?? null,
        economy: initMsg.economy ?? useOpsDeckStore.getState().economy,
        hostStats: initMsg.stats ?? useOpsDeckStore.getState().hostStats,
        leaderboard: Array.isArray(initMsg.leaderboard) ? initMsg.leaderboard : useOpsDeckStore.getState().leaderboard,
      });
      if (initMsg.control) applyControl(initMsg.control);
      handlers.onInit?.(initMsg);
      if (initMsg.mode === 'online') {
        requestNavigate('/game');
      }
      break;
    }
    case 'ddz:control': {
      applyControl(msg.control);
      break;
    }
    case 'ddz:economy-update': {
      if (msg.economy) useOpsDeckStore.getState().setEconomy(msg.economy);
      break;
    }
    case 'ddz:match-result-ack': {
      if (msg.matchKey) {
        const ack: DdzMatchResultAck = {
          matchKey: String(msg.matchKey),
          beanDelta: Number(msg.beanDelta ?? 0),
          balanceAfter: Number(msg.balanceAfter ?? 0),
          unlockedAchievements: Array.isArray(msg.unlockedAchievements) ? msg.unlockedAchievements : [],
          newlyUnlockedFeatures: Array.isArray(msg.newlyUnlockedFeatures) ? msg.newlyUnlockedFeatures : [],
          dailySoloRemaining: Number(msg.dailySoloRemaining ?? 0),
          role: msg.role === 'landlord' ? 'landlord' : 'peasant',
          isOnline: Boolean(msg.isOnline),
        };
        useOpsDeckStore.getState().recordAck(ack);
      }
      break;
    }
    case 'ddz:leaderboard': {
      if (Array.isArray(msg.entries)) {
        useOpsDeckStore.getState().setLeaderboard(msg.entries);
      }
      break;
    }
    case 'ddz:lan-incoming': {
      handlers.onLanIncoming?.(msg as DdzLanIncomingMessage);
      break;
    }
    case 'ddz:replay-done': {
      useOpsDeckStore.getState().setRecoveredReplay(false);
      handlers.onReplayDone?.();
      break;
    }
    default:
      break;
  }
}

export function initOpsDeckBridge(): void {
  if (typeof window === 'undefined') return;
  if (!initializedListener) {
    initializedListener = true;
    window.addEventListener('message', handleMessage);
    window.addEventListener('opsdeck-pack-control', (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      const action = typeof detail === 'string' ? detail : (detail?.action ?? detail?.type);
      if (action === 'pause') applyControl({ paused: true });
      else if (action === 'resume') applyControl({ paused: false });
      else if (action === 'mute') applyControl({ muted: true });
      else if (action === 'unmute') applyControl({ muted: false });
      else if (detail && typeof detail === 'object') {
        const patch: Partial<DdzControlState> = {};
        if (typeof detail.paused === 'boolean') patch.paused = detail.paused;
        if (typeof detail.muted === 'boolean') patch.muted = detail.muted;
        if (typeof detail.stealth === 'boolean') patch.stealth = detail.stealth;
        if (Object.keys(patch).length > 0) applyControl(patch);
      }
    });
  }
  if (!sentReady && isEmbedded()) {
    sentReady = true;
    sendReady();
    sendPauseSupport(true);
  }
}
`;

const DDZ_LOCAL_STATS_TS = `// 本地颗粒度战绩存储（与宿主 ddz:init / ddz:stats-update 合并，零后端依赖）。
import type { Role, Stats } from '@shared/types';
import { useOpsDeckStore, type DdzLeaderboardEntry } from '@/lib/opsdeckBridge';

const STORAGE_KEY = 'ddz-local-stats';

const DEFAULT_STATS: Stats = {
  gamesPlayed: 0,
  wins: 0,
  losses: 0,
  landlordWins: 0,
  landlordGames: 0,
  peasantWins: 0,
  peasantGames: 0,
  currentStreak: 0,
  maxStreak: 0,
  history: [],
};

function readAll(): Record<string, Stats> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  } catch { /* ignore */ }
  return {};
}

function writeAll(map: Record<string, Stats>): void {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(map)); } catch { /* ignore */ }
}

function keyOf(user?: string): string {
  return String(user ?? '').trim().slice(0, 12) || '玩家';
}

export function getLocalStats(user?: string): Stats {
  const all = readAll();
  const saved = all[keyOf(user)];
  const base: Stats = { ...DEFAULT_STATS, ...saved, history: [...(saved?.history ?? [])] };
  const host = useOpsDeckStore.getState().hostStats;
  if (host) {
    const hostGames = Number(host.gamesPlayed ?? 0);
    const hostWins = Number(host.wins ?? 0);
    const hostLosses = Number(host.losses ?? 0);
    if (hostGames > base.gamesPlayed) base.gamesPlayed = hostGames;
    if (hostWins > base.wins) base.wins = hostWins;
    if (hostLosses > base.losses) base.losses = hostLosses;
  }
  return base;
}

export function ensureLocalUser(user: string): void {
  const name = keyOf(user);
  const all = readAll();
  if (!all[name]) {
    all[name] = { ...DEFAULT_STATS, history: [] };
    writeAll(all);
  }
}

export function recordLocalGame(user: string | undefined, role: Role, won: boolean, score: number): Stats {
  const name = keyOf(user);
  const all = readAll();
  const saved = all[name];
  const stats: Stats = { ...DEFAULT_STATS, ...saved, history: [...(saved?.history ?? [])] };
  stats.gamesPlayed++;
  if (role === 'landlord') stats.landlordGames++;
  else stats.peasantGames++;
  if (won) {
    stats.wins++;
    if (role === 'landlord') stats.landlordWins++;
    else stats.peasantWins++;
    stats.currentStreak++;
    if (stats.currentStreak > stats.maxStreak) stats.maxStreak = stats.currentStreak;
  } else {
    stats.losses++;
    stats.currentStreak = 0;
  }
  stats.history.unshift({ date: new Date().toISOString(), role, won, score });
  if (stats.history.length > 50) stats.history = stats.history.slice(0, 50);
  all[name] = stats;
  writeAll(all);
  return stats;
}

export function buildStandaloneLeaderboard(username: string): DdzLeaderboardEntry[] {
  const name = keyOf(username);
  const st = getLocalStats(name);
  const bestScore = st.history.reduce((max, h) => Math.max(max, Number(h.score || 0)), 0);
  return [{
    id: 'local-self',
    name,
    source: 'self',
    wins: st.wins,
    losses: st.losses,
    draws: Math.max(0, st.gamesPlayed - st.wins - st.losses),
    gamesPlayed: st.gamesPlayed,
    winRate: st.gamesPlayed > 0 ? st.wins / st.gamesPlayed : 0,
    bestScore,
  }];
}
`;

const DDZ_LAN_HOST_TS = `// Option A 房主权威联机调度 + 全桌状态投影（纯前端 TypeScript，零后端依赖）。
import type { Card, Difficulty, GameMode, GameState, Play, Seat } from '@shared/types';
import {
  applyHostBid,
  applyHostMenzhua,
  applyHostPass,
  applyHostPlay,
  buildBroadcastState,
  createLanHostGame,
  hydrateGameFromBroadcast,
  isGameSeatHuman,
  stepHostAIOnce,
} from '@engine/gameService';
import { findBeatingPlays, findBeatingPlaysWithLaizi } from '@engine/rules';
import {
  sendLanEvent,
  sendLanIntent,
  useOpsDeckStore,
  waitPausable,
  type DdzInitMessage,
  type DdzLanEventPayload,
  type DdzLanIncomingMessage,
  type DdzLanIntentPayload,
  type DdzOnlineConfig,
} from '@/lib/opsdeckBridge';
import { useGameStore } from '@/store/gameStore';

const AI_NAMES = ['老张', '阿强', '小美', '大刘', '阿珍', '老王', '阿杰', '小林'];

let hostGameId: string | null = null;
let hostGen = 0;
let aiLoopRunning = false;
let seenActionIds = new Set<string>();
let lastAppliedSeq = -1;
let lastReplayRawState: GameState | null = null;
let currentRoomKey = '';
let pendingGuestTimer: ReturnType<typeof setTimeout> | null = null;

function makeActionId(): string {
  return \`\${Date.now().toString(36)}-\${Math.random().toString(36).slice(2, 10)}\`;
}

function resolveOnlineSeatConfig(initMsg: DdzInitMessage): {
  mode: GameMode;
  difficulty: Difficulty;
  humans: boolean[];
  names: string[];
} {
  const cfg: DdzOnlineConfig | null = initMsg.onlineConfig ?? null;
  const mode: GameMode = cfg?.mode ?? 'classic';
  const difficulty: Difficulty = cfg?.difficulty ?? 'standard';
  const humans: boolean[] = [false, false, false];
  const rawNames: Array<string | null> = [null, null, null];

  const seatsArr = Array.isArray(cfg?.seats) ? cfg!.seats : null;
  if (seatsArr && seatsArr.length > 0) {
    seatsArr.forEach((entry, idx) => {
      if (entry == null) return;
      if (typeof entry === 'string') {
        if (idx >= 0 && idx <= 2 && entry.trim()) {
          humans[idx] = true;
          rawNames[idx] = entry.trim().slice(0, 12);
        }
        return;
      }
      const seatIdx = typeof entry.seat === 'number' && entry.seat >= 0 && entry.seat <= 2 ? entry.seat : idx;
      if (seatIdx < 0 || seatIdx > 2) return;
      const isAi = entry.kind === 'ai' || entry.type === 'ai' || entry.isAi === true || entry.isHuman === false || entry.isBot === true;
      const isHuman = !isAi && (entry.kind === 'human' || entry.type === 'human' || entry.isHuman === true || Boolean(entry.peerId) || Boolean(entry.name));
      humans[seatIdx] = isHuman;
      if (entry.name && String(entry.name).trim()) {
        rawNames[seatIdx] = String(entry.name).trim().slice(0, 12);
      }
    });
  } else if (Array.isArray(initMsg.players)) {
    initMsg.players.forEach((p: any, idx: number) => {
      const seatIdx = typeof p?.seat === 'number' && p.seat >= 0 && p.seat <= 2 ? p.seat : idx;
      if (seatIdx < 0 || seatIdx > 2) return;
      const isAi = p?.kind === 'ai' || p?.type === 'ai' || p?.isAi === true || p?.isHuman === false || p?.isBot === true;
      humans[seatIdx] = !isAi;
      if (p?.name && String(p.name).trim()) {
        rawNames[seatIdx] = String(p.name).trim().slice(0, 12);
      }
    });
  }

  // 若宿主配置缺省，至少保证当前房主座位是真人
  if (!humans.some(Boolean)) {
    const mySeat = initMsg.mySeat === 1 || initMsg.mySeat === 2 ? initMsg.mySeat : 0;
    humans[mySeat] = true;
    rawNames[mySeat] = initMsg.myName?.trim().slice(0, 12) || '房主';
  }

  const used = new Set(rawNames.filter(Boolean) as string[]);
  const pool = AI_NAMES.filter((n) => !used.has(n));
  let pi = 0;
  const names = rawNames.map((n, s) => {
    if (n) return n;
    if (humans[s]) return \`玩家\${s + 1}\`;
    return pool[pi++ % Math.max(1, pool.length)] ?? AI_NAMES[s];
  });

  return { mode, difficulty, humans, names };
}

function laiziRanksOfState(raw: GameState): number[] {
  if (raw.laiziRank) return [raw.laiziRank];
  const ranks: number[] = [];
  if (raw.tianLaiziRank) ranks.push(raw.tianLaiziRank);
  if (raw.diLaiziRank) ranks.push(raw.diLaiziRank);
  return ranks;
}

/** 按接收端视角投影 Option A 广播态：隐藏对手手牌、计算本地记牌器与「要不起」。 */
export function projectStateForSeat(raw: GameState, mySeat: Seat, isSpectator: boolean): GameState {
  const isMenzhua = raw.mode === 'menzhua';
  const isFinished = raw.phase === 'finished';
  const hideMenzhuaOwn = isMenzhua && !raw.handRevealed && !isFinished;
  const landlordSeat = raw.result?.landlordSeat ?? raw.players.find((p) => p.role === 'landlord')?.seat ?? null;

  // 记牌器：除自己手牌外，场上尚未打出的各点数张数（对手手牌 + 尚未归入地主手牌的底牌）
  const remainingCards = new Array<number>(15).fill(0);
  const countRank = (r: number) => {
    const idx = 17 - r;
    if (idx >= 0 && idx < 15) remainingCards[idx]++;
  };
  let anyFullHands = false;
  for (let s = 0; s < 3; s++) {
    const h = raw.players[s]?.hand;
    if (Array.isArray(h)) {
      anyFullHands = true;
      if (isSpectator || s !== mySeat) {
        for (const c of h) countRank(c.rank);
      }
    }
  }
  if (anyFullHands) {
    if (landlordSeat === null && Array.isArray(raw.bottomCards)) {
      for (const c of raw.bottomCards) countRank(c.rank);
    }
  } else if (Array.isArray(raw.remainingCards) && raw.remainingCards.length === 15) {
    for (let i = 0; i < 15; i++) remainingCards[i] = raw.remainingCards[i];
  }

  let hasValidPlay: boolean | undefined;
  if (!isSpectator && raw.phase === 'playing' && raw.currentSeat === mySeat && raw.lastValidPlay) {
    const ownHand = raw.players[mySeat]?.hand;
    if (Array.isArray(ownHand)) {
      const last = raw.lastValidPlay.play;
      const laiziRanks = laiziRanksOfState(raw);
      const opts = { multiBomb: raw.mode === 'tiandilaizi' };
      const beats = laiziRanks.length > 0
        ? findBeatingPlaysWithLaizi(ownHand, last, laiziRanks, opts)
        : findBeatingPlays(ownHand, last, opts);
      hasValidPlay = beats.length > 0;
    }
  }

  const bottomVisible = isFinished || (
    landlordSeat !== null && (!isMenzhua || (!isSpectator && mySeat === landlordSeat))
  );
  const revealedBottom = isMenzhua && landlordSeat !== null
    ? (!isSpectator && mySeat === landlordSeat)
    : raw.revealedBottom;

  return {
    gameId: raw.gameId,
    dealNumber: raw.dealNumber,
    mode: raw.mode,
    difficulty: raw.difficulty,
    playerName: isSpectator ? '观战' : (raw.players[mySeat]?.name ?? raw.playerName),
    laiziRank: raw.laiziRank,
    tianLaiziRank: raw.tianLaiziRank,
    diLaiziRank: raw.diLaiziRank,
    phase: raw.phase,
    currentSeat: raw.currentSeat,
    players: raw.players.map((p, s) => {
      let hand: Card[] | undefined;
      if (isFinished) {
        hand = p.hand ? [...p.hand] : undefined;
      } else if (isSpectator || hideMenzhuaOwn) {
        hand = undefined;
      } else if (s === mySeat) {
        hand = p.hand ? [...p.hand] : undefined;
      }
      return {
        seat: p.seat,
        name: p.name,
        isHuman: p.isHuman,
        cardCount: p.cardCount,
        hand,
        role: p.role,
        hasMingCard: p.hasMingCard,
      };
    }),
    bottomCards: bottomVisible && Array.isArray(raw.bottomCards) ? [...raw.bottomCards] : [],
    revealedBottom,
    lastPlay: raw.lastPlay,
    lastValidPlay: raw.lastValidPlay,
    seatLastPlays: raw.seatLastPlays.map((p) => (p ? { ...p, cards: [...p.cards] } : null)),
    seatPassed: [...raw.seatPassed],
    passCount: raw.passCount,
    bidState: raw.bidState ? { ...raw.bidState, bids: [...raw.bidState.bids] } : null,
    bidResults: raw.bidResults ? raw.bidResults.map((b) => ({ ...b })) : undefined,
    multiplier: { ...raw.multiplier },
    result: raw.result ? { ...raw.result, scores: [...raw.result.scores] } : null,
    remainingCards,
    hasValidPlay,
    log: [],
    mingCard: raw.mingCard,
    mingCardSeat: raw.mingCardSeat,
    handRevealed: raw.handRevealed,
    menzhuaDoubled: raw.menzhuaDoubled,
  };
}

function clearGuestPending(): void {
  if (pendingGuestTimer) {
    clearTimeout(pendingGuestTimer);
    pendingGuestTimer = null;
  }
}

export function resetLanRuntime(): void {
  hostGen++;
  hostGameId = null;
  aiLoopRunning = false;
  seenActionIds.clear();
  lastAppliedSeq = -1;
  lastReplayRawState = null;
  clearGuestPending();
}

function emitAndApplyHostEvent(payload: DdzLanEventPayload, silent = false): void {
  sendLanEvent(payload);
  applyProjectedEvent(payload, silent);
}

function applyProjectedEvent(payload: DdzLanEventPayload, silent: boolean): void {
  const ops = useOpsDeckStore.getState();
  const projected = projectStateForSeat(payload.state, ops.mySeat, ops.isSpectator);
  const store = useGameStore.getState();
  clearGuestPending();
  if (store.loading) useGameStore.setState({ loading: false });

  if (silent) {
    lastReplayRawState = payload.state;
    store.applySilentReplayState(ops.roomId ?? 'lan', ops.mySeat, ops.myName, projected);
    return;
  }

  const ev = payload.event;
  if (ev.action === 'init' || !store.state || store.state.gameId !== projected.gameId) {
    store.setOnlineSession(ops.roomId ?? 'lan', ops.mySeat, ops.myName, projected, []);
    return;
  }
  if (ev.action === 'redeal') {
    void store.playSnapshots([{
      state: projected,
      event: { seat: (ev.seat ?? projected.currentSeat) as Seat, action: 'redeal', delay: 0 },
    }]);
    return;
  }
  if (ev.action === 'reveal') {
    void store.playSnapshots([{
      state: projected,
      event: { seat: (ev.seat ?? projected.currentSeat) as Seat, action: 'reveal', delay: 0 },
    }]);
    return;
  }
  if (ev.action === 'bid' || ev.action === 'play' || ev.action === 'pass' || ev.action === 'turn') {
    void store.playSnapshots([{
      state: projected,
      event: {
        seat: (ev.seat ?? projected.currentSeat) as Seat,
        action: ev.action,
        value: ev.value as number | Play | undefined,
        delay: 0,
      },
    }]);
    return;
  }
  store.applyOnlineState(projected);
}

async function pumpHostAI(): Promise<void> {
  if (aiLoopRunning) return;
  const ops = useOpsDeckStore.getState();
  if (ops.mode !== 'online' || ops.myRole !== 'host' || ops.isSpectator || ops.inRecoveredReplay) return;
  if (!hostGameId) return;

  const myGen = hostGen;
  aiLoopRunning = true;
  try {
    let guard = 0;
    while (myGen === hostGen && guard++ < 200) {
      const curOps = useOpsDeckStore.getState();
      if (curOps.mode !== 'online' || curOps.myRole !== 'host' || curOps.inRecoveredReplay) break;

      // 等待发牌、抽癞子、闷抓翻牌动画结束或暂停恢复
      const gs = useGameStore.getState();
      if (gs.isDealing || gs.isDrawingWild || gs.dealIntro || gs.isRevealingMenzhua || curOps.control.paused || curOps.control.stealth) {
        const ok = await waitPausable(150, () => myGen !== hostGen);
        if (!ok) break;
        continue;
      }

      if (!hostGameId || isGameSeatHuman(hostGameId)) break;
      const step = stepHostAIOnce(hostGameId);
      if (!step) break;

      const waited = await waitPausable(step.delay, () => myGen !== hostGen);
      if (!waited) break;

      for (const item of step.emits) {
        emitAndApplyHostEvent({
          dealNumber: item.state.dealNumber ?? 0,
          event: item.event,
          state: item.state,
        });
      }
      if (step.finished) break;
    }
  } finally {
    if (myGen === hostGen) aiLoopRunning = false;
  }
}

export function notifyHostReadyForAI(): void {
  void pumpHostAI();
}

function startFreshHostGame(initMsg: DdzInitMessage): void {
  resetLanRuntime();
  const { mode, difficulty, humans, names } = resolveOnlineSeatConfig(initMsg);
  const created = createLanHostGame(mode, difficulty, humans, names);
  hostGameId = created.gameId;
  const payload: DdzLanEventPayload = {
    dealNumber: created.state.dealNumber ?? 0,
    event: { action: 'init', seat: created.state.currentSeat, delay: 0 },
    state: created.state,
  };
  emitAndApplyHostEvent(payload, false);
  void pumpHostAI();
}

export function handleOpsDeckInit(initMsg: DdzInitMessage): void {
  const roomKey = \`\${initMsg.roomId ?? ''}:\${initMsg.roundId ?? ''}\`;
  if (initMsg.mode !== 'online') {
    resetLanRuntime();
    currentRoomKey = '';
    useGameStore.getState().exitOnline();
    return;
  }
  if (currentRoomKey !== roomKey) {
    resetLanRuntime();
    currentRoomKey = roomKey;
  }
  const ops = useOpsDeckStore.getState();
  if (ops.myRole === 'host' && !ops.isSpectator) {
    if (ops.inRecoveredReplay) {
      // 等待宿主推回历史 ddz_event，在 ddz:replay-done 时重建权威对局
      lastReplayRawState = null;
      return;
    }
    startFreshHostGame(initMsg);
  } else {
    lastReplayRawState = null;
    useGameStore.setState({
      online: true,
      roomId: ops.roomId ?? 'lan',
      mySeat: ops.mySeat,
      onlineName: ops.myName,
      error: null,
    });
  }
}

function executeHostIntent(seat: Seat, payload: DdzLanIntentPayload): void {
  if (!hostGameId || !payload || typeof payload !== 'object') return;
  const actionId = String(payload.actionId ?? '');
  if (actionId) {
    if (seenActionIds.has(actionId)) return;
    seenActionIds.add(actionId);
  }

  let res: { emits: Array<{ event: DdzLanEventPayload['event']; state: GameState }>; error?: string } | null = null;
  if (payload.kind === 'bid') {
    res = applyHostBid(hostGameId, seat, Number(payload.bid ?? 0));
  } else if (payload.kind === 'menzhua') {
    res = applyHostMenzhua(hostGameId, seat, payload.choice === 'menzhua' ? 'menzhua' : 'kanpai');
  } else if (payload.kind === 'play') {
    const choice = payload.playType && typeof payload.mainRank === 'number'
      ? { type: payload.playType, mainRank: payload.mainRank }
      : undefined;
    res = applyHostPlay(hostGameId, seat, Array.isArray(payload.cards) ? payload.cards : [], choice);
  } else if (payload.kind === 'pass') {
    res = applyHostPass(hostGameId, seat);
  }

  if (!res || res.error || res.emits.length === 0) {
    if (res?.error) {
      useGameStore.getState().setError(res.error);
    }
    return;
  }

  for (const item of res.emits) {
    emitAndApplyHostEvent({
      dealNumber: item.state.dealNumber ?? 0,
      event: item.event,
      state: item.state,
    });
  }
  void pumpHostAI();
}

export function submitLanPlayerAction(
  kind: 'bid' | 'menzhua' | 'play' | 'pass',
  extra: { bid?: number; choice?: 'menzhua' | 'kanpai'; cards?: Card[]; playType?: string; mainRank?: number } = {},
): boolean {
  const ops = useOpsDeckStore.getState();
  if (ops.mode !== 'online' || ops.isSpectator || ops.inRecoveredReplay) return false;
  const payload: DdzLanIntentPayload = {
    actionId: makeActionId(),
    seat: ops.mySeat,
    kind,
    ...extra,
  };
  if (ops.myRole === 'host') {
    executeHostIntent(ops.mySeat, payload);
    return true;
  }
  useGameStore.setState({ loading: true, error: null });
  clearGuestPending();
  pendingGuestTimer = setTimeout(() => {
    pendingGuestTimer = null;
    useGameStore.setState({ loading: false });
  }, 6000);
  sendLanIntent(payload);
  return true;
}

export function handleLanIncoming(msg: DdzLanIncomingMessage): void {
  const ops = useOpsDeckStore.getState();
  if (msg.actionType === 'ddz_chat') {
    if (ops.inRecoveredReplay || msg.replayed) return;
    const seat = typeof msg.fromSeat === 'number' ? msg.fromSeat : Number(msg.payload?.seat ?? 0);
    const voiceIndex = Number(msg.payload?.voiceIndex ?? 0);
    if (!ops.isSpectator && seat === ops.mySeat) return;
    useGameStore.getState().handleRemoteChat(seat, voiceIndex);
    return;
  }

  if (msg.actionType === 'ddz_intent') {
    if (ops.myRole !== 'host' || ops.isSpectator || ops.inRecoveredReplay || msg.replayed) return;
    const p = msg.payload as DdzLanIntentPayload;
    if (!p) return;
    const seat = (typeof msg.fromSeat === 'number' && msg.fromSeat >= 0 && msg.fromSeat <= 2
      ? msg.fromSeat
      : (p.seat === 1 || p.seat === 2 ? p.seat : 0)) as Seat;
    executeHostIntent(seat, p);
    return;
  }

  if (msg.actionType === 'ddz_event') {
    const isSilent = Boolean(ops.inRecoveredReplay || msg.replayed);
    // 房主在实时阶段忽略自己发出的广播回显；仅在重放恢复阶段消费历史 ddz_event。
    if (ops.myRole === 'host' && !isSilent) return;
    if (typeof msg.seq === 'number') {
      if (msg.seq <= lastAppliedSeq) return;
      lastAppliedSeq = msg.seq;
    }
    const payload = msg.payload as DdzLanEventPayload;
    if (!payload || !payload.state) return;
    applyProjectedEvent(payload, isSilent);
  }
}

export function handleReplayDone(): void {
  const ops = useOpsDeckStore.getState();
  if (ops.mode !== 'online') return;
  if (lastReplayRawState) {
    const projected = projectStateForSeat(lastReplayRawState, ops.mySeat, ops.isSpectator);
    useGameStore.getState().applySilentReplayState(ops.roomId ?? 'lan', ops.mySeat, ops.myName, projected);
    if (ops.myRole === 'host' && !ops.isSpectator) {
      const cfg = resolveOnlineSeatConfig({
        mode: 'online',
        myName: ops.myName,
        myRole: ops.myRole,
        mySeat: ops.mySeat,
        onlineConfig: ops.onlineConfig,
        players: ops.players,
      });
      hostGameId = hydrateGameFromBroadcast(lastReplayRawState, cfg.humans);
      void pumpHostAI();
    }
    lastReplayRawState = null;
  } else if (ops.myRole === 'host' && !ops.isSpectator && !hostGameId) {
    // 历史日志为空，正常开局
    startFreshHostGame({
      mode: 'online',
      myName: ops.myName,
      myRole: ops.myRole,
      mySeat: ops.mySeat,
      roomId: ops.roomId,
      roundId: ops.roundId,
      onlineConfig: ops.onlineConfig,
      players: ops.players,
    });
  }
}

export { buildBroadcastState };
`;

// ======================= 源码补丁 =======================

function patchStageSources(stageDir) {
  // 1. 替换 api/game/statsStore.ts 为浏览器纯前端兼容桩。
  writeStageFile(stageDir, 'api/game/statsStore.ts', BROWSER_STATS_STORE_TS);

  // 2. 在 api/game/gameService.ts 末尾追加纯 TS 房主权威联机步进 / 广播 / 恢复辅助函数（100% 复用原引擎规则）。
  let gameService = readStageFile(stageDir, 'api/game/gameService.ts');
  const hostHelpers = `
// ==================== OpsDeck Option A 房主权威联机辅助 ====================
function cloneBroadcastPlay(p: Play | null): Play | null {
  return p ? { ...p, cards: [...p.cards] } : null;
}

/** 构造用于 Option A 局域网广播的完整桌面态（保留全部手牌供接收端投影，裁剪 log 保证载荷极小）。 */
export function buildBroadcastState(game: InternalGame): GameState & { _playCounts?: number[] } {
  const remainingCards = new Array<number>(15).fill(0);
  for (let rank = 17; rank >= 3; rank--) {
    const total = rank >= 16 ? 1 : 4;
    const inHand = game.hands[0].filter((c) => c.rank === rank).length;
    const played = game.cardTracker.get(rank) || 0;
    remainingCards[17 - rank] = total - inHand - played;
  }
  return {
    gameId: game.gameId,
    dealNumber: game.bidRedealCount,
    mode: game.mode,
    difficulty: game.difficulty,
    laiziRank: game.laiziRank ?? undefined,
    tianLaiziRank: game.tianLaiziRank ?? undefined,
    diLaiziRank: game.diLaiziRank ?? undefined,
    phase: game.phase,
    currentSeat: game.currentSeat,
    players: game.hands.map((hand, seat) => ({
      seat: seat as 0 | 1 | 2,
      name: game.playerNames[seat],
      isHuman: game.humans[seat] ?? seat === 0,
      cardCount: hand.length,
      hand: [...hand],
      role: game.roles[seat] ?? undefined,
      hasMingCard: game.mingCardSeat === (seat as 0 | 1 | 2),
    })),
    bottomCards: [...game.bottomCards],
    revealedBottom: game.revealedBottom,
    lastPlay: game.lastPlay ? { seat: game.lastPlay.seat, play: cloneBroadcastPlay(game.lastPlay.play)! } : null,
    lastValidPlay: game.lastValidPlay ? { seat: game.lastValidPlay.seat, play: cloneBroadcastPlay(game.lastValidPlay.play)! } : null,
    seatLastPlays: game.seatLastPlays.map(cloneBroadcastPlay),
    seatPassed: [...game.seatPassed],
    passCount: game.passCount,
    bidState: game.bidState ? { ...game.bidState, bids: [...game.bidState.bids] } : null,
    bidResults: (game.bidState?.bids ?? game.completedBids ?? []).map((b) => ({ ...b })),
    multiplier: { ...game.multiplier },
    result: game.result ? { ...game.result, scores: [...game.result.scores] } : null,
    remainingCards,
    log: [],
    mingCard: game.mingCard ?? undefined,
    mingCardSeat: game.mingCardSeat ?? undefined,
    handRevealed: game.handRevealed,
    menzhuaDoubled: game.menzhuaDoubled,
    _playCounts: [...game.playCounts],
  };
}

export interface HostEmitItem {
  event: {
    action: 'init' | 'turn' | 'redeal' | 'reveal' | 'bid' | 'menzhua' | 'play' | 'pass';
    seat?: number;
    value?: unknown;
    delay?: number;
  };
  state: GameState;
}

export function createLanHostGame(
  mode: GameMode,
  difficulty: Difficulty,
  humans: boolean[],
  names: string[],
): { gameId: string; state: GameState } {
  // 创建会话但不提前同步执行 AI，使房主能够按拟人化节奏逐步广播。
  const { gameId } = createGameSession(mode, difficulty, [true, true, true], names, 0);
  const game = getGame(gameId)!;
  game.humans = [...humans];
  return { gameId, state: buildBroadcastState(game) };
}

export function isGameSeatHuman(gameId: string): boolean {
  const game = getGame(gameId);
  if (!game) return true;
  if (game.phase !== 'menzhuaChoice' && game.phase !== 'bidding' && game.phase !== 'playing') return true;
  return isHumanSeat(game, game.currentSeat);
}

function resolveBiddingEndEmits(game: InternalGame, emits: HostEmitItem[]): void {
  if (!game.bidState) return;
  if (game.bidState.highestBid === 3 || game.bidState.bidCount >= 3) {
    if (game.bidState.highestSeat === null || game.bidState.highestBid === 0) {
      redealGame(game);
      emits.push({
        event: { action: 'redeal', seat: game.currentSeat, delay: 850 },
        state: buildBroadcastState(game),
      });
    } else {
      assignLandlord(game, game.bidState.highestSeat!, game.bidState.highestBid);
      game.phase = 'playing';
      game.currentSeat = game.landlordSeat!;
      emits.push({
        event: { action: 'turn', seat: game.currentSeat, delay: 0 },
        state: buildBroadcastState(game),
      });
    }
  }
}

export function applyHostMenzhua(gameId: string, seat: Seat, choice: 'menzhua' | 'kanpai'): { emits: HostEmitItem[]; error?: string } {
  const game = getGame(gameId);
  if (!game) return { emits: [], error: '对局不存在' };
  if (game.phase !== 'menzhuaChoice') return { emits: [], error: '当前非闷抓选择阶段' };
  if (!isHumanSeat(game, seat)) return { emits: [], error: '该座位不是真人' };
  if (game.currentSeat !== seat || seat !== game.mingCardSeat) return { emits: [], error: '非你的回合' };
  processMenzhuaChoice(game, seat, choice);
  return {
    emits: [{
      event: { action: choice === 'kanpai' ? 'reveal' : 'bid', seat, value: choice === 'kanpai' ? 0 : 3, delay: 0 },
      state: buildBroadcastState(game),
    }],
  };
}

export function applyHostBid(gameId: string, seat: Seat, bid: number): { emits: HostEmitItem[]; error?: string } {
  const game = getGame(gameId);
  if (!game) return { emits: [], error: '对局不存在' };
  if (game.phase !== 'bidding') return { emits: [], error: '当前非叫分阶段' };
  if (!isHumanSeat(game, seat)) return { emits: [], error: '该座位不是真人' };
  if (game.currentSeat !== seat) return { emits: [], error: '非你的回合' };
  if (!game.bidState) return { emits: [], error: '叫分状态异常' };
  if (bid !== 0 && bid <= game.bidState.highestBid) return { emits: [], error: '叫分必须高于当前最高分' };
  processBid(game, seat, bid);
  const emits: HostEmitItem[] = [{
    event: { action: 'bid', seat, value: bid, delay: 0 },
    state: buildBroadcastState(game),
  }];
  resolveBiddingEndEmits(game, emits);
  return { emits };
}

export function applyHostPlay(
  gameId: string,
  seat: Seat,
  cards: Card[],
  choice?: { type: string; mainRank: number },
): { emits: HostEmitItem[]; error?: string } {
  const game = getGame(gameId);
  if (!game) return { emits: [], error: '对局不存在' };
  if (game.phase !== 'playing') return { emits: [], error: '当前非出牌阶段' };
  if (!isHumanSeat(game, seat)) return { emits: [], error: '该座位不是真人' };
  if (game.currentSeat !== seat) return { emits: [], error: '非你的回合' };
  const handIds = new Set(game.hands[seat].map((c) => c.id));
  if (!cards.length || !cards.every((c) => handIds.has(c.id))) return { emits: [], error: '选牌包含不在手中的牌' };
  const laiziRanks = laiziRanksOf(game);
  let play: Play | null;
  if (laiziRanks.length > 0 && choice) {
    const all = identifyPlaysWithLaizi(cards, laiziRanks, laiziOpts(game));
    play = all.find((p) => p.type === choice.type && p.mainRank === choice.mainRank) ?? null;
    if (!play) return { emits: [], error: '所选牌型与选牌不符' };
  } else if (laiziRanks.length > 0) {
    play = identifyPlayWithLaizi(cards, laiziRanks, laiziOpts(game));
  } else {
    play = identifyPlay(cards, laiziOpts(game));
  }
  if (!play) return { emits: [], error: '不是合法牌型' };
  if (game.lastValidPlay && !canBeat(play, game.lastValidPlay.play)) return { emits: [], error: '牌型无法压过上家' };
  executePlay(game, seat, play);
  return {
    emits: [{
      event: { action: 'play', seat, value: cloneBroadcastPlay(play), delay: 0 },
      state: buildBroadcastState(game),
    }],
  };
}

export function applyHostPass(gameId: string, seat: Seat): { emits: HostEmitItem[]; error?: string } {
  const game = getGame(gameId);
  if (!game) return { emits: [], error: '对局不存在' };
  if (game.phase !== 'playing') return { emits: [], error: '当前非出牌阶段' };
  if (!isHumanSeat(game, seat)) return { emits: [], error: '该座位不是真人' };
  if (game.currentSeat !== seat) return { emits: [], error: '非你的回合' };
  if (!game.lastValidPlay) return { emits: [], error: '领出阶段不可不出' };
  executePass(game, seat);
  return {
    emits: [{
      event: { action: 'pass', seat, delay: 0 },
      state: buildBroadcastState(game),
    }],
  };
}

export function stepHostAIOnce(gameId: string): { delay: number; emits: HostEmitItem[]; finished: boolean } | null {
  const game = getGame(gameId);
  if (!game) return null;
  if (game.phase === 'finished') return null;
  if (isHumanSeat(game, game.currentSeat)) return null;
  const seat = game.currentSeat;

  if (game.phase === 'menzhuaChoice') {
    if (seat !== game.mingCardSeat) return null;
    const bidEst = decideBid({ hand: game.hands[seat], seat, currentHigh: 0, difficulty: game.difficulty, isFirstBidder: true });
    const choice: 'menzhua' | 'kanpai' = bidEst >= 2 ? 'menzhua' : 'kanpai';
    processMenzhuaChoice(game, seat, choice);
    return {
      delay: bidDelay(),
      emits: [{
        event: { action: choice === 'kanpai' ? 'reveal' : 'bid', seat, value: choice === 'menzhua' ? 3 : 0, delay: 0 },
        state: buildBroadcastState(game),
      }],
      finished: (game.phase as string) === 'finished',
    };
  }

  if (game.phase === 'bidding' && game.bidState) {
    const bid = decideBid({
      hand: game.hands[seat],
      seat,
      currentHigh: game.bidState.highestBid,
      difficulty: game.difficulty,
      isFirstBidder: game.bidState.bidCount === 0,
    });
    processBid(game, seat, bid);
    const emits: HostEmitItem[] = [{
      event: { action: 'bid', seat, value: bid, delay: 0 },
      state: buildBroadcastState(game),
    }];
    resolveBiddingEndEmits(game, emits);
    return { delay: bidDelay(), emits, finished: (game.phase as string) === 'finished' };
  }

  if (game.phase === 'playing') {
    const play = decidePlay(makeAIContext(game, seat));
    if (play) {
      executePlay(game, seat, play);
      return {
        delay: playDelay(play),
        emits: [{
          event: { action: 'play', seat, value: cloneBroadcastPlay(play), delay: 0 },
          state: buildBroadcastState(game),
        }],
        finished: (game.phase as string) === 'finished',
      };
    }
    executePass(game, seat);
    return {
      delay: passDelay(),
      emits: [{
        event: { action: 'pass', seat, delay: 0 },
        state: buildBroadcastState(game),
      }],
      finished: (game.phase as string) === 'finished',
    };
  }
  return null;
}

/** 断线重放恢复结束后，从广播快照重建房主权威内存会话。 */
export function hydrateGameFromBroadcast(raw: GameState & { _playCounts?: number[] }, humans: boolean[]): string {
  const hands: Card[][] = raw.players.map((p) => (Array.isArray(p.hand) ? [...p.hand] : []));
  const bottomCards = Array.isArray(raw.bottomCards) ? [...raw.bottomCards] : [];
  const landlordSeat = raw.result?.landlordSeat ?? raw.players.find((p) => p.role === 'landlord')?.seat ?? null;

  // 反推已打出点数（54 张总牌数 - 三家手牌 - 未分配的底牌）
  const cardTracker = new Map<number, number>();
  for (let rank = 3; rank <= 17; rank++) {
    const total = rank >= 16 ? 1 : 4;
    let remaining = 0;
    for (const h of hands) for (const c of h) if (c.rank === rank) remaining++;
    if (landlordSeat === null) for (const c of bottomCards) if (c.rank === rank) remaining++;
    const played = Math.max(0, total - remaining);
    if (played > 0) cardTracker.set(rank, played);
  }

  const game: InternalGame = {
    gameId: raw.gameId,
    mode: raw.mode,
    difficulty: raw.difficulty,
    laiziRank: raw.laiziRank ?? null,
    tianLaiziRank: raw.tianLaiziRank ?? null,
    diLaiziRank: raw.diLaiziRank ?? null,
    phase: raw.phase,
    currentSeat: raw.currentSeat,
    hands,
    bottomCards,
    revealedBottom: raw.revealedBottom,
    roles: raw.players.map((p) => p.role ?? null),
    landlordSeat,
    lastPlay: raw.lastPlay,
    lastValidPlay: raw.lastValidPlay,
    seatLastPlays: raw.seatLastPlays.map(cloneBroadcastPlay),
    seatPassed: [...raw.seatPassed],
    passCount: raw.passCount,
    bidState: raw.bidState ? { ...raw.bidState, bids: [...raw.bidState.bids] } : null,
    completedBids: raw.bidResults ? raw.bidResults.map((b) => ({ ...b })) : undefined,
    multiplier: { ...raw.multiplier },
    cardTracker,
    playCounts: Array.isArray(raw._playCounts) && raw._playCounts.length === 3 ? [...raw._playCounts] : [0, 0, 0],
    result: raw.result ? { ...raw.result, scores: [...raw.result.scores] } : null,
    log: [],
    playerNames: raw.players.map((p) => p.name),
    bidRedealCount: raw.dealNumber ?? 0,
    humans: [...humans],
    mingCard: raw.mingCard ?? null,
    mingCardSeat: raw.mingCardSeat ?? null,
    menzhuaPhase: raw.mode === 'menzhua' ? (raw.handRevealed ? 'kanpai' : 'waiting') : null,
    handRevealed: raw.handRevealed ?? (raw.mode !== 'menzhua'),
    menzhuaDoubled: Boolean(raw.menzhuaDoubled),
  };
  saveGame(game);
  return game.gameId;
}
`;
  gameService = `${gameService}\n${hostHelpers}`;
  writeStageFile(stageDir, 'api/game/gameService.ts', gameService);

  // 3. 写入 vite.config.ts（base: './'、无 react-dev-locator、无代理、assetsInlineLimit: 0 保留全部 1:1 音频文件）。
  writeStageFile(stageDir, 'vite.config.ts', `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tsconfigPaths from 'vite-tsconfig-paths';

export default defineConfig({
  base: './',
  plugins: [react(), tsconfigPaths()],
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
  },
});
`);

  // 4. 修正 tsconfig.json：移除 node/express types，增加 @engine/* 映射。
  const tsconfigPath = path.join(stageDir, 'tsconfig.json');
  const tsconfig = JSON.parse(fs.readFileSync(tsconfigPath, 'utf8'));
  tsconfig.compilerOptions = tsconfig.compilerOptions || {};
  tsconfig.compilerOptions.types = ['vite/client'];
  tsconfig.compilerOptions.paths = {
    ...(tsconfig.compilerOptions.paths || {}),
    '@/*': ['./src/*'],
    '@shared/*': ['./shared/*'],
    '@engine/*': ['./api/game/*'],
  };
  fs.writeFileSync(tsconfigPath, `${JSON.stringify(tsconfig, null, 2)}\n`, 'utf8');

  // 5. 修正 index.html：移除 dev import.meta.hot 内联脚本，/ico.ico → ./ico.ico。
  let indexHtml = readStageFile(stageDir, 'index.html');
  indexHtml = indexHtml.replace(/\s*<script type="module">\s*if \(import\.meta\.hot\?\.on\)[\s\S]*?<\/script>\r?\n?/i, '\n');
  indexHtml = indexHtml.replace(/href="\/ico\.ico"/g, 'href="./ico.ico"');
  indexHtml = indexHtml.replace(/src="\/src\/main\.tsx"/g, 'src="./src/main.tsx"');
  writeStageFile(stageDir, 'index.html', indexHtml);

  // 6. 移除 src/index.css 顶部 Google Fonts 外网 @import（离线包严格 CSP），并保证根节点高 100%。
  let indexCss = readStageFile(stageDir, 'src/index.css');
  indexCss = indexCss.replace(/^@import url\(['"]https:\/\/fonts\.googleapis\.com\/[^)]+\);\r?\n?/m, '');
  indexCss += `\n/* OpsDeck：确保 iframe 视口高度精确匹配，避免半像素溢出滚动条。 */\nhtml, body, #root { height: 100%; }\n`;
  writeStageFile(stageDir, 'src/index.css', indexCss);

  // 7. 移除 src/dph.css 牌桌中央水印规则（保留 LICENSE-Midnight-Parlor.txt 遵守 MPL-2.0），并注入一屏紧凑布局与固定操作槽位样式。
  let dphCss = readStageFile(stageDir, 'src/dph.css');
  const watermarkRuleRe = /\.dph-table-surface::after\s*\{[^}]*Forever_XK[^}]*\}/;
  if (!watermarkRuleRe.test(dphCss)) {
    throw new Error('补丁定位失败（src/dph.css）：未找到牌桌水印规则 .dph-table-surface::after');
  }
  dphCss = dphCss.replace(watermarkRuleRe, '');
  dphCss += `
/* OpsDeck 一屏紧凑适配：消除首页与牌桌竖向滚动条，并固定对局操作槽位防止手牌跳动。 */
@media(min-width:761px){
  .dph-home{height:100vh;height:100dvh;min-height:0;display:flex;flex-direction:column;overflow:hidden;}
  .dph-header{width:100%;max-width:1440px;margin:0 auto;padding:12px 4%;flex-shrink:0;}
  .dph-main{flex:1;min-height:0;width:min(1180px,92%);margin:0 auto;align-items:center;gap:clamp(20px,3vw,48px);padding:4px 0 8px;}
  .dph-welcome{min-height:0;height:100%;display:flex;flex-direction:column;justify-content:center;padding:8px 0 24px 8px;}
  .dph-host-wrap{height:min(420px,calc(100% - 10px));width:min(350px,62%);right:-12px;}
  .dph-scene-caption{bottom:4px;}
  .dph-play-panel{max-height:100%;overflow-y:auto;padding:20px 24px 16px;}
  .dph-footer{flex-shrink:0;margin:0 auto;padding:10px 0;}
}
@media(max-height:760px) and (min-width:761px){
  .dph-header{padding:9px 4%;}
  .dph-brand{font-size:22px;}
  .dph-brand>span{width:38px;height:40px;font-size:27px;}
  .dph-profile img{width:36px;height:36px;}
  .dph-icon{width:34px;height:34px;}
  .dph-main{grid-template-columns:1fr 410px;gap:24px;}
  .dph-welcome{padding-bottom:18px;}
  .dph-welcome h1{font-size:clamp(38px,6.4vh,52px);margin:14px 0 10px;line-height:1.18;}
  .dph-welcome>p{line-height:1.75;max-width:240px;}
  .dph-host-wrap{height:min(360px,calc(100% - 4px));width:min(300px,60%);right:-10px;}
  .dph-host-note{bottom:32px;left:-28px;padding:9px 14px;}
  .dph-play-panel{padding:14px 18px 12px;border-radius:18px;}
  .dph-panel-heading{margin-bottom:10px;}
  .dph-panel-heading h2{font-size:18px;margin-top:4px;}
  .dph-stamp{padding:3px 6px;font-size:10px;}
  .dph-modes{gap:7px;}
  .dph-mode{min-height:46px;padding:6px 9px;gap:8px;}
  .dph-mode-symbol{width:30px;height:30px;font-size:21px;}
  .dph-mode-name{font-size:12px;}
  .dph-mode-name small{margin-top:2px;}
  .dph-mode-description{min-height:0;padding:6px 0;font-size:10px;line-height:1.45;}
  .dph-difficulty-label{padding-bottom:6px;}
  .dph-difficulties{gap:6px;margin-bottom:10px;}
  .dph-difficulties button{padding:6px 8px;font-size:11.5px;}
  .dph-difficulties button small{margin-top:2px;}
  .dph-start{padding:9px 16px;font-size:17px;}
  .dph-start small{margin-top:2px;}
  .dph-online{padding:9px 4px 0;font-size:11.5px;}
  .dph-footer{padding:7px 0;}
}
@media(max-height:580px) and (min-width:761px){
  .dph-header{padding:6px 3.5%;}
  .dph-brand{font-size:19px;}
  .dph-brand>span{width:32px;height:34px;font-size:23px;}
  .dph-brand small{display:none;}
  .dph-main{grid-template-columns:1fr 395px;gap:18px;padding:2px 0 4px;}
  .dph-welcome h1{font-size:34px;margin:8px 0 6px;}
  .dph-welcome>p{font-size:11px;line-height:1.5;}
  .dph-host-note,.dph-scene-caption{display:none;}
  .dph-host-wrap{height:min(300px,calc(100% + 4px));width:250px;right:-6px;}
  .dph-play-panel{padding:11px 16px 9px;}
  .dph-panel-heading{margin-bottom:7px;}
  .dph-panel-heading .dph-eyebrow{display:none;}
  .dph-panel-heading h2{font-size:16px;margin:0;}
  .dph-mode{min-height:40px;padding:5px 8px;}
  .dph-mode-symbol{width:26px;height:26px;font-size:18px;}
  .dph-mode-description{padding:4px 0;font-size:9.5px;}
  .dph-difficulty-label{padding-bottom:4px;font-size:10.5px;}
  .dph-difficulties{margin-bottom:7px;}
  .dph-difficulties button{padding:4px 6px;}
  .dph-difficulties button small{display:none;}
  .dph-start{padding:7px 14px;font-size:15.5px;}
  .dph-online{padding:6px 2px 0;}
  .dph-online small{display:none;}
  .dph-footer{padding:5px 0;}
}
.dph-table{height:100vh;height:100dvh;min-height:0;max-height:100dvh;overflow:hidden;}
.ddz-fit .dph-table,.ddz-rotate-root .dph-table{height:100%!important;max-height:100%!important;}
.dph-table>.dph-table-toolbar{padding:4px 14px;gap:8px;flex-wrap:nowrap;flex-shrink:0;}
.dph-table>.dph-table-toolbar .ddz-table-tool{padding:6px 10px;white-space:nowrap;}
.dph-table>.dph-table-toolbar>div:nth-child(2){padding:4px 12px;gap:8px;border-radius:12px;}
.dph-table>.dph-table-toolbar>div:nth-child(2) .text-2xl{font-size:1.15rem;line-height:1.2;}
.dph-table>.dph-table-toolbar>div:nth-child(2) .text-lg{font-size:0.95rem;line-height:1.15;}
.dph-table .ddz-bottom-row{flex-shrink:0;}
.dph-table .dph-table-surface{flex:1;min-height:0;overflow:hidden;}
.dph-table .ddz-top-seats{flex-shrink:0;padding-top:8px;padding-bottom:0;}
.dph-table .ddz-top-seats .dph-seat-avatar{width:48px;height:48px;}
.dph-table .ddz-top-seats>div{gap:4px;}
.dph-table .ddz-top-seats [data-seat-hand]{height:52px;display:flex;align-items:flex-start;justify-content:center;}
.dph-table .ddz-top-seats [data-seat-hand]>*{scale:.76;transform-origin:top center;}
.dph-table .ddz-top-seats [data-play-area-seat]{min-height:68px;}
.dph-table .ddz-top-seats>div:first-child [data-play-area-seat]{align-self:flex-start;}
.dph-table .ddz-top-seats>div:last-child [data-play-area-seat]{align-self:flex-end;}
.dph-table .dph-table-surface>.flex-1{min-height:0;overflow:hidden;}
.dph-table .ddz-player-zone{position:relative;flex-shrink:0;height:146px;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:4px;padding-bottom:8px;z-index:30;}
.dph-table .ddz-player-play-slot{height:84px;width:100%;display:flex;align-items:center;justify-content:center;flex-shrink:0;}
.dph-table .ddz-player-play-slot [data-play-area-seat]{min-height:72px;height:100%;}
.dph-table .ddz-player-action-slot{position:relative;height:48px;width:100%;display:flex;align-items:flex-end;justify-content:center;flex-shrink:0;overflow:visible;}
.dph-table .ddz-player-action-slot :is(.btn-gold,.btn-red,.btn-ghost){padding:7px 18px!important;font-size:15px!important;line-height:1.25;}
.dph-table .ddz-bid-overlay{position:absolute;bottom:0;left:50%;transform:translateX(-50%);z-index:40;white-space:nowrap;}
.dph-table .ddz-bid-overlay>div{gap:8px;}
.dph-table .ddz-choice-overlay{position:absolute;bottom:54px;left:50%;transform:translateX(-50%);z-index:45;max-width:min(760px,94%);width:max-content;}
.dph-table .dph-hand-tray{flex-shrink:0;padding:4px 14px;}
.dph-table .dph-hand-tray .ddz-hand-header{margin-bottom:2px;}
.dph-table .dph-hand-tray>div:last-child{min-height:104px;padding-bottom:2px;}
`;
  writeStageFile(stageDir, 'src/dph.css', dphCss);

  // 8. 写入纯前端桥接与本地战绩模块。
  writeStageFile(stageDir, 'src/lib/opsdeckBridge.ts', OPSDECK_BRIDGE_TS);
  writeStageFile(stageDir, 'src/lib/ddzLocalStats.ts', DDZ_LOCAL_STATS_TS);
  writeStageFile(stageDir, 'src/lib/ddzLanHost.ts', DDZ_LAN_HOST_TS);

  // 9. 更新 src/store/userStore.ts：增加 syncHostUsername（保留本机声线选择）。
  let userStore = readStageFile(stageDir, 'src/store/userStore.ts');
  userStore = replaceExact(
    userStore,
    '  setProfile: (username: string, gender: UserGender) => void;\n}',
    '  setProfile: (username: string, gender: UserGender) => void;\n  /** 从宿主 ddz:init 同步昵称，不覆盖本机语音声线选择 */\n  syncHostUsername: (username: string) => void;\n}',
    'src/store/userStore.ts (interface)',
  );
  userStore = replaceExact(
    userStore,
    '    set({ username: name, gender });\n  },\n}));',
    `    set({ username: name, gender });\n  },\n  syncHostUsername: (username) => {\n    const name = username.trim().slice(0, 12);\n    if (!name) return;\n    try { localStorage.setItem(NAME_KEY, name); } catch { /* ignore */ }\n    set({ username: name });\n  },\n}));`,
    'src/store/userStore.ts (impl)',
  );
  writeStageFile(stageDir, 'src/store/userStore.ts', userStore);

  // 10. 更新 src/lib/soundManager.ts：支持宿主 opsdeck-pack-control 与 hostSuppressed 暂停/静音/隐身。
  let soundMgr = readStageFile(stageDir, 'src/lib/soundManager.ts');
  soundMgr = replaceExact(
    soundMgr,
    'class SoundManager {\n  private enabled = true;',
    'class SoundManager {\n  private enabled = true;\n  private hostSuppressed = false;',
    'src/lib/soundManager.ts (field)',
  );
  soundMgr = replaceExact(
    soundMgr,
    `    // 高频短音效复用池：每音效预创建 4 个已加载实例，轮转复用`,
    `    // 监听宿主 opsdeck-pack-control 广播（pause/resume/mute/unmute）
    if (typeof window !== 'undefined') {
      window.addEventListener('opsdeck-pack-control', (ev: Event) => {
        const detail = (ev as CustomEvent).detail;
        const action = typeof detail === 'string' ? detail : (detail?.action ?? detail?.type);
        if (action === 'pause' || action === 'mute') this.setHostSuppressed(true);
        else if (action === 'resume' || action === 'unmute') this.setHostSuppressed(false);
      });
    }
    // 高频短音效复用池：每音效预创建 4 个已加载实例，轮转复用`,
    'src/lib/soundManager.ts (listener)',
  );
  soundMgr = replaceExact(
    soundMgr,
    `  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) {
      this.stopVoicePreview();
      this.activeAudios.forEach(audio => audio.pause());
      this.activeAudios.clear();
      Object.values(this.sfxPool).flat().forEach(audio => audio.pause());
    }
    // 背景音乐同步开关
    if (this.bgm) {
      if (on) void this.bgm.play().catch(() => { /* 忽略 */ });
      else this.bgm.pause();
    }
  }`,
    `  private pauseAllAudio(): void {
    this.stopVoicePreview();
    this.activeAudios.forEach((audio) => audio.pause());
    this.activeAudios.clear();
    Object.values(this.sfxPool).flat().forEach((audio) => audio.pause());
    this.bgm?.pause();
  }

  private canPlay(): boolean {
    return this.enabled && !this.hostSuppressed;
  }

  setHostSuppressed(suppressed: boolean): void {
    this.hostSuppressed = suppressed;
    if (suppressed) {
      this.pauseAllAudio();
    } else if (this.enabled && this.bgm) {
      void this.bgm.play().catch(() => { /* 忽略 */ });
    }
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) {
      this.pauseAllAudio();
    } else if (this.canPlay() && this.bgm) {
      void this.bgm.play().catch(() => { /* 忽略 */ });
    }
  }`,
    'src/lib/soundManager.ts (setEnabled)',
  );
  soundMgr = replaceExact(
    soundMgr,
    `    if (!this.enabled || !url) return;\n    this.previewAudio = new Audio(url);`,
    `    if (!this.canPlay() || !url) return;\n    this.previewAudio = new Audio(url);`,
    'src/lib/soundManager.ts (previewVoice)',
  );
  soundMgr = replaceExact(
    soundMgr,
    `  private play(url: string | undefined, volume = 0.9): void {\n    if (!this.enabled || !url) return;`,
    `  private play(url: string | undefined, volume = 0.9): void {\n    if (!this.canPlay() || !url) return;`,
    'src/lib/soundManager.ts (play)',
  );
  soundMgr = replaceExact(
    soundMgr,
    `  private playPooled(name: string, volume: number): void {\n    if (!this.enabled) return;`,
    `  private playPooled(name: string, volume: number): void {\n    if (!this.canPlay()) return;`,
    'src/lib/soundManager.ts (playPooled)',
  );
  soundMgr = replaceExact(
    soundMgr,
    `    if (this.bgmName === name && this.bgm) {\n      if (!this.enabled) return;\n      void this.bgm.play().catch(() => {\n        const resume = () => {\n          window.removeEventListener('pointerdown', resume);\n          window.removeEventListener('keydown', resume);\n          if (this.enabled && this.bgmName === name) void this.bgm?.play().catch(() => { /* 忽略 */ });`,
    `    if (this.bgmName === name && this.bgm) {\n      if (!this.canPlay()) return;\n      void this.bgm.play().catch(() => {\n        const resume = () => {\n          window.removeEventListener('pointerdown', resume);\n          window.removeEventListener('keydown', resume);\n          if (this.canPlay() && this.bgmName === name) void this.bgm?.play().catch(() => { /* 忽略 */ });`,
    'src/lib/soundManager.ts (playBgm same)',
  );
  soundMgr = replaceExact(
    soundMgr,
    `    if (!this.enabled) return;\n    void audio.play().catch(() => {\n      // 自动播放被拦截：监听用户首次交互后重试（去重防止多层叠加）\n      const resume = () => {\n        window.removeEventListener('pointerdown', resume);\n        window.removeEventListener('keydown', resume);\n        if (this.enabled && this.bgmName === name) void this.bgm?.play().catch(() => { /* 忽略 */ });`,
    `    if (!this.canPlay()) return;\n    void audio.play().catch(() => {\n      // 自动播放被拦截：监听用户首次交互后重试（去重防止多层叠加）\n      const resume = () => {\n        window.removeEventListener('pointerdown', resume);\n        window.removeEventListener('keydown', resume);\n        if (this.canPlay() && this.bgmName === name) void this.bgm?.play().catch(() => { /* 忽略 */ });`,
    'src/lib/soundManager.ts (playBgm new)',
  );
  soundMgr = replaceExact(
    soundMgr,
    `  ensureBgm(name: BgmName): void {\n    if (!this.enabled) return;`,
    `  ensureBgm(name: BgmName): void {\n    if (!this.canPlay()) return;`,
    'src/lib/soundManager.ts (ensureBgm)',
  );
  writeStageFile(stageDir, 'src/lib/soundManager.ts', soundMgr);

  // 11. 更新 src/components/dph/TransparentVideoEffect.tsx：暂停/隐身时冻结视频和看门狗计时器。
  writeStageFile(stageDir, 'src/components/dph/TransparentVideoEffect.tsx', `import { useEffect, useRef } from 'react';
import { useOpsDeckStore } from '@/lib/opsdeckBridge';

/** All clips are silent: game events own the original announcement/explosion
 * audio, so a fallback or style change never replays or doubles those sounds. */
export default function TransparentVideoEffect({ onEnded, onUnavailable, src, label }: {
  onEnded: () => void; onUnavailable: () => void; src: string; label: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const paused = useOpsDeckStore((s) => s.control.paused || s.control.stealth);
  const callbacks = useRef({ onEnded, onUnavailable });
  callbacks.current = { onEnded, onUnavailable };
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    let active = true;
    let failed = false;
    let watchdog: ReturnType<typeof setTimeout> | null = null;
    const clearWatchdog = () => {
      if (watchdog) { clearTimeout(watchdog); watchdog = null; }
    };
    const armWatchdog = (ms: number) => {
      clearWatchdog();
      if (useOpsDeckStore.getState().control.paused || useOpsDeckStore.getState().control.stealth) return;
      watchdog = setTimeout(fail, ms);
    };
    const fail = () => {
      if (!active || failed) return;
      failed = true;
      clearWatchdog();
      callbacks.current.onUnavailable();
    };
    const progress = () => armWatchdog(4000);
    element.addEventListener('timeupdate', progress);
    element.addEventListener('error', fail);
    if (!useOpsDeckStore.getState().control.paused && !useOpsDeckStore.getState().control.stealth) {
      armWatchdog(6000);
      void element.play().catch(fail);
    }
    return () => {
      active = false;
      clearWatchdog();
      element.removeEventListener('timeupdate', progress);
      element.removeEventListener('error', fail);
      element.pause();
    };
  }, []);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    if (paused) {
      element.pause();
    } else if (!element.ended) {
      void element.play().catch(() => { /* ignore resume rejection */ });
    }
  }, [paused]);
  return <div className="ddz-transparent-play-video" aria-label={label}>
    <video ref={video} src={src} autoPlay muted playsInline preload="auto"
      disablePictureInPicture onEnded={() => callbacks.current.onEnded()} />
  </div>;
}
`);

  // 12. 替换 src/lib/api.ts 为纯前端 TypeScript 引擎调用（零 axios / 零 /api）。
  writeStageFile(stageDir, 'src/lib/api.ts', `// 纯前端 API 适配层：直接调用内存 TS 斗地主引擎，零后端/HTTP 依赖。
import type {
  Card, CreateGameResponse, Difficulty, GameMode, GameState, Snapshot, Stats, LeaderboardEntry,
} from '@shared/types';
import {
  createGame as engineCreateGame,
  playerAnalyze as engineAnalyze,
  playerBid as engineBid,
  playerHint as engineHint,
  playerMenzhua as engineMenzhua,
  playerPass as enginePass,
  playerPlay as enginePlay,
} from '@engine/gameService';
import { ensureLocalUser, getLocalStats } from '@/lib/ddzLocalStats';
import { useOpsDeckStore } from '@/lib/opsdeckBridge';

export interface PlayChoiceInfo {
  type: string;
  mainRank: number;
  length: number;
  isLaiziBomb?: boolean;
  beats: boolean;
}

function makeErr(message: string, extra?: { state?: GameState; snapshots?: Snapshot[] }): Error {
  const err = new Error(message) as Error & { response?: { data: { error: string; state?: GameState; snapshots?: Snapshot[] } } };
  err.response = { data: { error: message, ...extra } };
  return err;
}

export async function createGame(mode: GameMode, difficulty: Difficulty, playerName?: string): Promise<CreateGameResponse> {
  return engineCreateGame(mode, difficulty, playerName);
}

export async function bidGame(gameId: string, bid: number): Promise<{ state: GameState; snapshots: Snapshot[] }> {
  const res = engineBid(gameId, bid, 0);
  if (res.error) throw makeErr(res.error, { state: res.state, snapshots: res.snapshots });
  return { state: res.state, snapshots: res.snapshots };
}

export async function playGame(
  gameId: string,
  cards: Card[],
  choice?: { type: string; mainRank: number },
): Promise<{ state: GameState; snapshots: Snapshot[] }> {
  const res = enginePlay(gameId, cards, 0, choice);
  if (res.error) throw makeErr(res.error, { state: res.state, snapshots: res.snapshots });
  return { state: res.state, snapshots: res.snapshots };
}

export async function analyzeGame(gameId: string, cards: Card[]): Promise<{ plays: PlayChoiceInfo[] }> {
  const res = engineAnalyze(gameId, cards, 0);
  if (res.error) throw makeErr(res.error);
  return { plays: res.plays };
}

export async function passGame(gameId: string): Promise<{ state: GameState; snapshots: Snapshot[] }> {
  const res = enginePass(gameId, 0);
  if (res.error) throw makeErr(res.error, { state: res.state, snapshots: res.snapshots });
  return { state: res.state, snapshots: res.snapshots };
}

export async function hintGame(gameId: string): Promise<{ cards: Card[] | null }> {
  return { cards: engineHint(gameId, 0) };
}

export async function menzhuaGame(
  gameId: string,
  choice: 'menzhua' | 'kanpai',
): Promise<{ state: GameState; snapshots: Snapshot[] }> {
  const res = engineMenzhua(gameId, choice, 0);
  if (res.error) throw makeErr(res.error, { state: res.state, snapshots: res.snapshots });
  return { state: res.state, snapshots: res.snapshots };
}

export async function getStats(user?: string): Promise<Stats> {
  return getLocalStats(user);
}

export async function registerUser(username: string): Promise<void> {
  ensureLocalUser(username);
}

export async function getLeaderboard(): Promise<LeaderboardEntry[]> {
  return useOpsDeckStore.getState().leaderboard.map((e) => {
    const wr = typeof e.winRate === 'number' && Number.isFinite(e.winRate) ? (e.winRate > 1 ? e.winRate / 100 : e.winRate) : 0;
    return {
      username: e.name,
      gamesPlayed: typeof e.gamesPlayed === 'number' ? e.gamesPlayed : 0,
      wins: typeof e.wins === 'number' ? e.wins : 0,
      winRate: wr,
    };
  });
}
`);

  // 13. 替换 src/lib/gameWS.ts 为零网络桩。
  writeStageFile(stageDir, 'src/lib/gameWS.ts', `// 离线资源包桩：联机同步已改由宿主 postMessage (ddz:lan-event / ddz:lan-intent / ddz:lan-chat) 承载。
import type { GameState, Snapshot } from '@shared/types';

export type WSStateHandler = (state: GameState) => void;
export type WSSnapshotHandler = (snapshot: Snapshot) => void;
export type WSChatHandler = (seat: number, voiceIndex: number) => void;

class GameWSStub {
  subscribe(_roomId: string, _seat: number | undefined, _onState: WSStateHandler, _onSnapshot: WSSnapshotHandler, _onChat?: WSChatHandler) {}
  sendChat(_voiceIndex: number) {}
  unsubscribe() {}
}

export const gameWS = new GameWSStub();
`);

  // 14. 替换 src/lib/onlineApi.ts：零 axios/HTTP；analyze/hint 直接走本地纯 TS 规则与 AI 引擎。
  writeStageFile(stageDir, 'src/lib/onlineApi.ts', `// 离线资源包联机适配层：房间大厅由宿主管理，手牌分析与提示直接基于本地可见手牌纯 TS 计算。
import type { Card, Difficulty, GameMode, GameState, Seat, Snapshot } from '@shared/types';
import { canBeat, identifyPlay, identifyPlaysWithLaizi } from '@engine/rules';
import { getHint } from '@engine/aiEngine';
import type { PlayChoiceInfo } from '@/lib/api';

const CID_KEY = 'ddz_client_id';
const NAME_KEY = 'ddz_player_name';

export function getClientId(): string {
  try {
    let id = sessionStorage.getItem(CID_KEY);
    if (!id) {
      id = \`\${Date.now().toString(36)}-\${Math.random().toString(36).slice(2, 10)}\`;
      sessionStorage.setItem(CID_KEY, id);
    }
    return id;
  } catch {
    return 'local-client';
  }
}

export function getPlayerName(): string {
  try { return localStorage.getItem(NAME_KEY) || ''; } catch { return ''; }
}
export function setPlayerName(name: string): void {
  try { localStorage.setItem(NAME_KEY, name); } catch { /* ignore */ }
}

export interface RoomListItem {
  roomId: string;
  mode: GameMode;
  hostName: string;
  playerCount: number;
  playerNames: string[];
}

export interface RoomState {
  roomId: string;
  mode: GameMode;
  difficulty: Difficulty;
  hostId: string;
  players: ({ clientId: string; name: string; seat: Seat; isHost: boolean } | null)[];
  status: 'waiting' | 'playing' | 'finished';
  gameId: string | null;
  mySeat: Seat | null;
  state: GameState | null;
}

export interface WithSnapshots {
  snapshots?: Snapshot[];
}

function laiziRanksFromState(state: GameState): number[] {
  if (state.laiziRank) return [state.laiziRank];
  const ranks: number[] = [];
  if (state.tianLaiziRank) ranks.push(state.tianLaiziRank);
  if (state.diLaiziRank) ranks.push(state.diLaiziRank);
  return ranks;
}

export function analyzeLocalHand(state: GameState, cards: Card[]): { plays: PlayChoiceInfo[] } {
  const laiziRanks = laiziRanksFromState(state);
  const opts = { multiBomb: state.mode === 'tiandilaizi' };
  const plays = laiziRanks.length > 0
    ? identifyPlaysWithLaizi(cards, laiziRanks, opts)
    : (() => { const p = identifyPlay(cards, opts); return p ? [p] : []; })();
  const last = state.lastValidPlay?.play ?? null;
  return {
    plays: plays.map((p) => ({
      type: p.type,
      mainRank: p.mainRank,
      length: p.length,
      isLaiziBomb: p.isLaiziBomb,
      beats: !last || canBeat(p, last),
    })),
  };
}

export function hintLocalHand(state: GameState, mySeat: Seat): { cards: Card[] | null } {
  const hand = state.players[mySeat]?.hand;
  if (!hand || !hand.length || state.phase !== 'playing' || state.currentSeat !== mySeat) {
    return { cards: null };
  }
  return {
    cards: getHint(hand, state.lastValidPlay?.play ?? null, laiziRanksFromState(state), state.mode === 'tiandilaizi'),
  };
}

export async function listRooms(): Promise<RoomListItem[]> { return []; }
export async function createRoom(_mode: GameMode, _difficulty: Difficulty, _name: string): Promise<string> {
  throw new Error('请从宿主界面打开局域网联机大厅');
}
export async function joinRoom(_roomId: string, _name: string): Promise<string> {
  throw new Error('请从宿主界面打开局域网联机大厅');
}
export async function leaveRoom(_roomId: string): Promise<void> {}
export async function startRoom(_roomId: string): Promise<{ gameId: string; state: GameState; snapshots?: Snapshot[] }> {
  throw new Error('请从宿主界面开始联机对局');
}
export async function fetchRoomState(_roomId: string): Promise<RoomState> {
  throw new Error('联机状态由宿主消息推送');
}
export async function onlineBid(_roomId: string, _bid: number): Promise<{ state: GameState } & WithSnapshots> {
  throw new Error('联机动作经由宿主通道发送');
}
export async function onlinePlay(_roomId: string, _cards: Card[], _choice?: { type: string; mainRank: number }): Promise<{ state: GameState } & WithSnapshots> {
  throw new Error('联机动作经由宿主通道发送');
}
export async function onlineAnalyze(_roomId: string, _cards: Card[]): Promise<{ plays: PlayChoiceInfo[] }> {
  return { plays: [] };
}
export async function onlinePass(_roomId: string): Promise<{ state: GameState } & WithSnapshots> {
  throw new Error('联机动作经由宿主通道发送');
}
export async function onlineHint(_roomId: string): Promise<{ cards: Card[] | null }> {
  return { cards: null };
}
export async function onlineMenzhua(_roomId: string, _choice: 'menzhua' | 'kanpai'): Promise<{ state: GameState } & WithSnapshots> {
  throw new Error('联机动作经由宿主通道发送');
}
`);

  // 15. 更新 src/store/gameStore.ts：接入纯 TS 本地分析/提示、Option A 联机意图发送、暂停感知回放、静音重放恢复、语音桥接。
  let gameStore = readStageFile(stageDir, 'src/store/gameStore.ts');
  gameStore = replaceExact(
    gameStore,
    `import { currentUsername, currentUserGender } from '@/store/userStore';`,
    `import { currentUsername, currentUserGender } from '@/store/userStore';
import { isEmbedded, sendLanChat, useOpsDeckStore, waitPausable } from '@/lib/opsdeckBridge';
import { notifyHostReadyForAI, submitLanPlayerAction } from '@/lib/ddzLanHost';`,
    'src/store/gameStore.ts (imports)',
  );
  gameStore = replaceExact(
    gameStore,
    `  applyOnlineState: (state: GameState) => void;   // 应用联机状态并播放差异音效
  onlineDeal: () => void;                          // 联机模式下触发发牌动画
  exitOnline: () => void;`,
    `  applyOnlineState: (state: GameState) => void;   // 应用联机状态并播放差异音效
  applySilentReplayState: (roomId: string, mySeat: Seat, name: string, state: GameState) => void;
  onlineDeal: () => void;                          // 联机模式下触发发牌动画
  exitOnline: () => void;`,
    'src/store/gameStore.ts (interface)',
  );
  gameStore = replaceExact(
    gameStore,
    `  finishMenzhuaReveal: () => {
    const pending = get().pendingSnapshots;
    set({ isRevealingMenzhua: false, pendingSnapshots: [] });
    if (pending.length) void get().playSnapshots(pending);
  },

  finishDealing: () => {
    if (get().isDrawingWild || get().dealIntro) return;
    const { pendingSnapshots } = get();
    // 原子切换到回放起点，避免先解除遮罩、再回退状态的一帧闪现。
    const first = pendingSnapshots[0];
    const skipTurn = first?.event.action === 'turn' && get().state && dealKey(first.state) === dealKey(get().state!);
    set({ isDealing: false, pendingSnapshots: [], state: skipTurn ? first.state : get().state });
    const replay = skipTurn ? pendingSnapshots.slice(1) : pendingSnapshots;
    if (replay.length) void get().playSnapshots(replay);
  },`,
    `  finishMenzhuaReveal: () => {
    const pending = get().pendingSnapshots;
    set({ isRevealingMenzhua: false, pendingSnapshots: [] });
    if (pending.length) void get().playSnapshots(pending);
    if (get().online) notifyHostReadyForAI();
  },

  finishDealing: () => {
    if (get().isDrawingWild || get().dealIntro) return;
    const { pendingSnapshots } = get();
    // 原子切换到回放起点，避免先解除遮罩、再回退状态的一帧闪现。
    const first = pendingSnapshots[0];
    const skipTurn = first?.event.action === 'turn' && get().state && dealKey(first.state) === dealKey(get().state!);
    set({ isDealing: false, pendingSnapshots: [], state: skipTurn ? first.state : get().state });
    const replay = skipTurn ? pendingSnapshots.slice(1) : pendingSnapshots;
    if (replay.length) void get().playSnapshots(replay);
    if (get().online) notifyHostReadyForAI();
  },`,
    'src/store/gameStore.ts (finish animations)',
  );
  gameStore = replaceExact(
    gameStore,
    `    try {
      const res = online && roomId
        ? await onlineApi.onlineAnalyze(roomId, cards)
        : gameId ? await api.analyzeGame(gameId, cards) : null;`,
    `    try {
      const res = online
        ? onlineApi.analyzeLocalHand(state, cards)
        : gameId ? await api.analyzeGame(gameId, cards) : null;`,
    'src/store/gameStore.ts (analyzeSelection)',
  );
  gameStore = replaceExact(
    gameStore,
    `    // 联机模式：提交叫分，若后端返回 snapshots 则按节奏回放（保证 AI「思考」1.5s+）
    if (online && roomId) {
      set({ loading: true, error: null });
      try {
        const res = await onlineApi.onlineBid(roomId, bid);
        set({ loading: false });
        const snaps = res.snapshots;
        if (snaps && snaps.length > 0) {
          // 首个快照通常是自己的叫分 → 先发声再落状态（保证本地播报及时）
          playEventSound(snaps[0].event, snaps[0].state);
          set({ state: snaps[0].state });
          if (snaps.length > 1) get().playSnapshots(snaps.slice(1));
        } else if (res.state) {
          get().applyOnlineState(res.state);
        }
      } catch (e: any) {
        const errState = e?.response?.data?.state;
        if (errState) get().applyOnlineState(errState);
        set({ loading: false, error: e?.response?.data?.error || '叫分失败' });
      }
      return;
    }`,
    `    // 联机模式（Option A）：提交叫分意图给房主权威引擎
    if (online && roomId) {
      submitLanPlayerAction('bid', { bid });
      return;
    }`,
    'src/store/gameStore.ts (doBid online)',
  );
  gameStore = replaceExact(
    gameStore,
    `    if (online && roomId) {
      set({ loading: true, error: null });
      try {
        const res = await onlineApi.onlineMenzhua(roomId, choice);
        set({ loading: false });
        const snaps = res.snapshots;
        if (snaps && snaps.length > 0) {
          void get().playSnapshots(snaps);
        } else if (res.state) {
          get().applyOnlineState(res.state);
        }
      } catch (e: any) {
        const errState = e?.response?.data?.state;
        if (errState) get().applyOnlineState(errState);
        set({ loading: false, error: e?.response?.data?.error || '闷抓操作失败' });
      }
      return;
    }`,
    `    if (online && roomId) {
      submitLanPlayerAction('menzhua', { choice });
      return;
    }`,
    'src/store/gameStore.ts (doMenzhua online)',
  );
  gameStore = replaceExact(
    gameStore,
    `    // 联机模式
    if (online && roomId) {
      const hand = state.players[mySeat].hand || [];
      const cards = hand.filter((c) => selectedCards.has(c.id));
      if (cards.length === 0) {
        set({ error: '请先选牌' });
        return;
      }
      set({ loading: true, error: null });
      try {
        const res = await onlineApi.onlinePlay(roomId, cards, playChoice);
        set({ loading: false, selectedCards: new Set(), playChoices: [], chosenPlayIdx: 0 });
        // 立即播放"本机玩家"的出牌语音。注意：res.state 是 AI 动作执行完之后的最终状态，
        // 若本机的炸弹/王炸被两家直接 pass，一轮结束会清空 seatLastPlays（新一轮领出），
        // 最终状态里已读不到本机刚出的牌 → 炸弹/王炸完全无声。
        // 因此优先从 snapshots[0]（AI 动作前的状态）读取本机的牌。
        const preState = res.snapshots?.[0]?.state ?? res.state;
        const myPlay = preState?.seatLastPlays?.[mySeat] ?? res.state?.seatLastPlays?.[mySeat];
        if (myPlay && myPlay.cards.length > 0) {
          // state 为动作前状态：lastPlay 非空（非 pass）即本机跟牌压制
          sound.playCards(mySeat, myPlay, isFollowPlay(state, mySeat));
          const cnt = res.state?.players?.[mySeat]?.cardCount ?? 99;
          if (cnt > 0 && cnt <= 2) sound.alarm(mySeat, cnt);
        }
        const snaps = res.snapshots;
        if (snaps && snaps.length > 0) {
          // 首个快照通常是"对家 AI"的动作（本端玩家的动作已在上方本地播报）。
          // 若未来后端扩展：把本机动作也写入 snapshots[0]，此处会因为 seat === mySeat 而跳过，避免双响。
          const ev = snaps[0].event;
          if (ev.action !== 'turn' && ev.seat !== mySeat) {
            playEventSound(ev, snaps[0].state);
          }
          set({ state: snaps[0].state });
          if (snaps.length > 1) get().playSnapshots(snaps.slice(1));
        } else if (res.state) {
          get().applyOnlineState(res.state);
        }
      } catch (e: any) {
        const errState = e?.response?.data?.state;
        if (errState) get().applyOnlineState(errState);
        set({ loading: false, error: e?.response?.data?.error || '出牌失败' });
      }
      return;
    }`,
    `    // 联机模式（Option A）：提交出牌意图给房主权威引擎
    if (online && roomId) {
      const hand = state.players[mySeat]?.hand || [];
      const cards = hand.filter((c) => selectedCards.has(c.id));
      if (cards.length === 0) {
        set({ error: '请先选牌' });
        return;
      }
      set({ selectedCards: new Set(), playChoices: [], chosenPlayIdx: 0 });
      submitLanPlayerAction('play', {
        cards,
        playType: playChoice?.type,
        mainRank: playChoice?.mainRank,
      });
      return;
    }`,
    'src/store/gameStore.ts (doPlay online)',
  );
  gameStore = replaceExact(
    gameStore,
    `    // 联机模式
    if (online && roomId) {
      set({ loading: true, error: null });
      try {
        const res = await onlineApi.onlinePass(roomId);
        set({ loading: false });
        // 本地先播报"本机玩家 不出"语音（res.state.lastPlay 即为刚执行的本机不出，
        // snapshots[0] 会是对家 AI 的回合动作，不再重复本机声音）
        sound.pass(mySeat);
        const snaps = res.snapshots;
        if (snaps && snaps.length > 0) {
          const ev = snaps[0].event;
          if (ev.action !== 'turn' && ev.seat !== mySeat) {
            playEventSound(ev, snaps[0].state);
          }
          set({ state: snaps[0].state });
          if (snaps.length > 1) get().playSnapshots(snaps.slice(1));
        } else if (res.state) {
          get().applyOnlineState(res.state);
        }
      } catch (e: any) {
        const errState = e?.response?.data?.state;
        if (errState) get().applyOnlineState(errState);
        set({ loading: false, error: e?.response?.data?.error || '操作失败' });
      }
      return;
    }`,
    `    // 联机模式（Option A）：提交不出意图给房主权威引擎
    if (online && roomId) {
      submitLanPlayerAction('pass');
      return;
    }`,
    'src/store/gameStore.ts (doPass online)',
  );
  gameStore = replaceExact(
    gameStore,
    `    // 联机模式
    if (online && roomId) {
      try {
        const res = await onlineApi.onlineHint(roomId);
        if (res.cards && res.cards.length > 0) {
          set({ selectedCards: new Set(res.cards.map((c) => c.id)) });
        } else {
          set({ error: '没有可出的牌' });
        }
      } catch {
        set({ error: '获取提示失败' });
      }
      return;
    }`,
    `    // 联机模式：直接从自己可见手牌本地纯 TS 计算提示
    if (online && roomId) {
      const curState = get().state;
      if (!curState) return;
      const res = onlineApi.hintLocalHand(curState, get().mySeat);
      if (res.cards && res.cards.length > 0) {
        set({ selectedCards: new Set(res.cards.map((c) => c.id)) });
      } else {
        set({ error: '没有可出的牌' });
      }
      return;
    }`,
    'src/store/gameStore.ts (doHint online)',
  );
  gameStore = replaceExact(
    gameStore,
    `      const snap = snapshots[index];
      await new Promise((r) => setTimeout(r, snap.event.delay));
      // 版本号不匹配说明已开始新游戏，中止旧快照播放
      if (version !== snapshotVersion) return;`,
    `      const snap = snapshots[index];
      const ok = await waitPausable(snap.event.delay, () => version !== snapshotVersion);
      if (!ok || version !== snapshotVersion) return;`,
    'src/store/gameStore.ts (playSnapshots wait)',
  );
  gameStore = replaceExact(
    gameStore,
    `  syncOnlineState: (state) => {
    get().applyOnlineState(state);
  },`,
    `  applySilentReplayState: (roomId, mySeat, name, state) => {
    snapshotVersion++;
    const scrubbed = scrubMenzhuaHands(state, mySeat);
    set({
      online: true,
      roomId,
      mySeat,
      onlineName: name,
      state: scrubbed,
      gameId: scrubbed.gameId,
      loading: false,
      error: null,
      selectedCards: new Set(),
      playChoices: [],
      chosenPlayIdx: 0,
      isPlayingSnapshots: false,
      isDealing: false,
      isDrawingWild: false,
      dealIntro: null,
      isRevealingMenzhua: false,
      pendingSnapshots: [],
      dealtGameId: dealKey(scrubbed),
    });
  },
  syncOnlineState: (state) => {
    get().applyOnlineState(state);
  },`,
    'src/store/gameStore.ts (applySilentReplayState)',
  );
  gameStore = replaceExact(
    gameStore,
    `  sendChat: (voiceIndex) => {
    const now = Date.now();
    if (now < get().chatCooldownUntil) return; // 冷却中（防刷屏）
    set({ chatCooldownUntil: now + CHAT_COOLDOWN_MS });
    const mySeat = get().mySeat;
    // 自己本地立即播放（用自己声线）+ 显示气泡
    sound.chatVoice(mySeat, voiceIndex);
    showChatBubble(set, mySeat, voiceIndex);
    // 联机模式：广播给房间内其他玩家
    if (get().online) gameWS.sendChat(voiceIndex);
  },`,
    `  sendChat: (voiceIndex) => {
    if (useOpsDeckStore.getState().isSpectator) return;
    const now = Date.now();
    if (now < get().chatCooldownUntil) return; // 冷却中（防刷屏）
    set({ chatCooldownUntil: now + CHAT_COOLDOWN_MS });
    const mySeat = get().mySeat;
    // 自己本地立即播放（用自己声线）+ 显示气泡
    sound.chatVoice(mySeat, voiceIndex);
    showChatBubble(set, mySeat, voiceIndex);
    // 联机模式：通过宿主 ddz:lan-chat 广播给房间内其他玩家
    if (get().online && isEmbedded()) sendLanChat(voiceIndex);
  },`,
    'src/store/gameStore.ts (sendChat)',
  );
  gameStore = replaceExact(
    gameStore,
    `  wsStart: () => {\n    const { roomId, mySeat, online } = get();\n    if (!online || !roomId) return;`,
    `  wsStart: () => {\n    if (isEmbedded()) return;\n    const { roomId, mySeat, online } = get();\n    if (!online || !roomId) return;`,
    'src/store/gameStore.ts (wsStart)',
  );
  writeStageFile(stageDir, 'src/store/gameStore.ts', gameStore);

  // 16. 更新 src/components/CardCounter.tsx：嵌入模式未解锁记牌器时隐藏牌数并显示锁定解锁按钮。
  writeStageFile(stageDir, 'src/components/CardCounter.tsx', `// 记牌器：显示除玩家手牌外，场上各点数剩余张数；宿主模式下未解锁时隐藏点数并提供解锁入口。
import { Lock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useThemeStore } from '@/store/themeStore';
import { isEmbedded, sendRequestUnlockTracker, useOpsDeckStore } from '@/lib/opsdeckBridge';

// 点数列表：从大到小（大王→小王→2→A→K→...→3）
const RANKS = [17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3];

function rankLabel(rank: number): string {
  if (rank === 11) return 'J';
  if (rank === 12) return 'Q';
  if (rank === 13) return 'K';
  if (rank === 14) return 'A';
  if (rank === 15) return '2';
  if (rank >= 16) return '王';
  return String(rank);
}

interface CardCounterProps {
  remaining: number[]; // index 0..14 ↔ rank 17..3（从大到小）
  laiziRanks?: number[];
}

export default function CardCounter({ remaining, laiziRanks }: CardCounterProps) {
  const isLight = useThemeStore((s) => s.theme === 'light');
  const economy = useOpsDeckStore((s) => s.economy);
  const embedded = isEmbedded();
  const trackerActive = Boolean(economy?.tracker?.active);

  if (embedded && !trackerActive) {
    const overdue = Boolean(economy?.hasOverdueLoan);
    const roundCost = economy?.tracker?.costs?.round;
    return (
      <button
        type="button"
        onClick={() => sendRequestUnlockTracker()}
        className={cn(
          'inline-flex items-center gap-2 rounded-lg backdrop-blur-sm border px-3.5 py-2 shadow-card text-xs font-body transition-all',
          isLight
            ? 'bg-white/85 border-amber-700/30 text-amber-900 hover:border-amber-600'
            : 'bg-ink-800/80 border-gold-600/40 text-gold-300 hover:border-gold-400',
        )}
      >
        <Lock className="w-3.5 h-3.5 shrink-0" />
        <span>记牌器 · 点击解锁</span>
        <span className={cn('text-[11px] opacity-80', overdue && (isLight ? 'text-red-600 font-bold' : 'text-vermilion-300 font-bold'))}>
          {overdue ? '借贷逾期 · 请先还款' : (roundCost != null ? \`单局 \${roundCost} 豆\` : '查看方案')}
        </span>
      </button>
    );
  }

  const laiziSet = new Set(laiziRanks ?? []);
  return (
    <div className={cn(
      'flex items-center gap-1 rounded-lg backdrop-blur-sm border px-2.5 py-1.5 shadow-card',
      isLight
        ? 'bg-white/80 border-amber-700/20'
        : 'bg-ink-800/70 border-gold-600/30',
    )}>
      {RANKS.map((rank, i) => {
        const isBigJoker = rank === 17;
        const isJoker = rank >= 16;
        const isLaizi = laiziSet.has(rank);
        const count = remaining[i] ?? 0;
        return (
          <div key={rank} className="flex flex-col items-center gap-0.5 min-w-[15px]">
            <span
              className={cn(
                'text-[9px] leading-none font-jpq',
                isLaizi ? (isLight ? 'text-red-600' : 'text-gold-300') :
                isBigJoker ? (isLight ? 'text-red-600' : 'text-vermilion-400') :
                isJoker ? (isLight ? 'text-gray-500' : 'text-ivory/60') :
                (isLight ? 'text-amber-900/70' : 'text-ivory/70'),
              )}
            >
              {rankLabel(rank)}
            </span>
            <span
              className={cn(
                'font-jpq text-sm leading-none',
                isLaizi ? (isLight ? 'text-red-500' : 'text-vermilion-300') :
                count === 4 ? (isLight ? 'text-red-600 font-bold' : 'text-vermilion-400 font-bold') :
                (isLight ? 'text-amber-800' : 'text-gold-300'),
              )}
            >
              {count}
            </span>
          </div>
        );
      })}
    </div>
  );
}
`);

  // 17. 更新 src/components/LeaderboardPanel.tsx：诚实标注本机 + 局域网牌友战绩并展示来源徽章。
  writeStageFile(stageDir, 'src/components/LeaderboardPanel.tsx', `import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown, RefreshCw, Trophy, X } from 'lucide-react';
import type { SortOrder } from '@shared/types';
import { isEmbedded, sendRequestLeaderboard, useOpsDeckStore, type DdzLeaderboardEntry } from '@/lib/opsdeckBridge';
import { buildStandaloneLeaderboard } from '@/lib/ddzLocalStats';
import './leaderboard.css';

type SortKey = 'gamesPlayed' | 'wins' | 'winRate' | 'bestScore';

const columns: { key: SortKey; label: string }[] = [
  { key: 'wins', label: '胜/负' },
  { key: 'gamesPlayed', label: '对局数' },
  { key: 'winRate', label: '胜率' },
  { key: 'bestScore', label: '最佳分' },
];

const SOURCE_LABEL: Record<DdzLeaderboardEntry['source'], string> = {
  self: '本机',
  lan_room: '当前房间',
  lan_peer: '局域网',
};

function winRatePercent(raw: number | null | undefined): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return raw > 1 ? raw : raw * 100;
}

function numericSortValue(entry: DdzLeaderboardEntry, key: SortKey): number | null {
  const raw = key === 'winRate' ? winRatePercent(entry.winRate) : entry[key];
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

function formatMaybeNumber(val: number | null | undefined): string {
  return typeof val === 'number' && Number.isFinite(val) ? String(val) : '—';
}

export default function LeaderboardPanel({ username, onClose }: { username: string; onClose: () => void }) {
  const embedded = isEmbedded();
  const hostEntries = useOpsDeckStore((s) => s.leaderboard);
  const [sort, setSort] = useState<SortKey>('wins');
  const [order, setOrder] = useState<SortOrder>('desc');
  const [refreshing, setRefreshing] = useState(false);

  const entries = useMemo<DdzLeaderboardEntry[]>(() => {
    if (embedded && hostEntries.length > 0) return hostEntries;
    if (embedded) return [];
    return buildStandaloneLeaderboard(username);
  }, [embedded, hostEntries, username]);

  const load = useCallback(() => {
    if (!embedded) return;
    setRefreshing(true);
    sendRequestLeaderboard();
    setTimeout(() => setRefreshing(false), 600);
  }, [embedded]);

  useEffect(() => {
    if (embedded) sendRequestLeaderboard();
  }, [embedded]);

  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', close);
    return () => document.removeEventListener('keydown', close);
  }, [onClose]);

  const sorted = useMemo(() => {
    const dir = order === 'asc' ? 1 : -1;
    return [...entries].sort((a, b) => {
      const av = numericSortValue(a, sort);
      const bv = numericSortValue(b, sort);
      if (av === null && bv !== null) return 1;
      if (av !== null && bv === null) return -1;
      if (av !== null && bv !== null && av !== bv) return (av - bv) * dir;
      const aw = typeof a.wins === 'number' ? a.wins : -1;
      const bw = typeof b.wins === 'number' ? b.wins : -1;
      if (aw !== bw) return bw - aw;
      const ag = typeof a.gamesPlayed === 'number' ? a.gamesPlayed : -1;
      const bg = typeof b.gamesPlayed === 'number' ? b.gamesPlayed : -1;
      return (bg - ag) || a.name.localeCompare(b.name, 'zh-CN');
    });
  }, [entries, sort, order]);

  const changeSort = (key: SortKey) => {
    setOrder(key === sort && order === 'desc' ? 'asc' : 'desc');
    setSort(key);
  };

  return <div className="dph-modal-scrim" onClick={onClose}>
    <section className="dph-dialog dph-leaderboard" role="dialog" aria-modal="true" aria-labelledby="leaderboard-title" onClick={(e) => e.stopPropagation()}>
      <button className="dph-dialog-close" aria-label="关闭排行榜" onClick={onClose} autoFocus><X size={20} /></button>
      <span className="dph-eyebrow">LOCAL &amp; LAN TABLE</span>
      <h2 id="leaderboard-title"><Trophy size={26} /> 本机 + 局域网牌友战绩</h2>
      <p className="dph-leaderboard-intro">仅汇总本机与当前已发现的局域网牌友真实对局记录，不含伪造全服排名。</p>
      <div className="dph-leaderboard-toolbar">
        <span>已汇总 · {entries.length} 位</span>
        <button onClick={load} disabled={refreshing || !embedded}><RefreshCw size={14} />{refreshing ? '正在同步…' : '刷新战绩'}</button>
      </div>
      <div className="dph-leaderboard-scroll" aria-busy={refreshing}>
        <table>
          <caption className="sr-only">本机与局域网牌友战绩，点击列头切换排序</caption>
          <thead>
            <tr>
              <th scope="col">名次</th>
              <th scope="col">玩家</th>
              {columns.map(({ key, label }) => (
                <th key={key} scope="col" aria-sort={sort === key ? (order === 'desc' ? 'descending' : 'ascending') : 'none'}>
                  <button onClick={() => changeSort(key)}>
                    {label}
                    {sort === key ? (order === 'desc' ? <ArrowDown size={13} /> : <ArrowUp size={13} />) : <ChevronsUpDown size={13} />}
                  </button>
                </th>
              ))}
              <th scope="col">云豆</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((entry, index) => {
              const wr = winRatePercent(entry.winRate);
              const badge = entry.sourceLabel || SOURCE_LABEL[entry.source] || '本机';
              const isMe = Boolean(entry.isSelf ?? entry.source === 'self');
              const wlText = (typeof entry.wins === 'number' || typeof entry.losses === 'number')
                ? \`\${formatMaybeNumber(entry.wins)}/\${formatMaybeNumber(entry.losses)}\`
                : '—';
              return (
                <tr key={entry.id} className={isMe ? 'is-me' : ''}>
                  <td><span className={\`dph-rank \${index < 3 ? \`rank-\${index + 1}\` : ''}\`}>{index + 1}</span></td>
                  <th scope="row">
                    <span>{entry.name}</span>
                    <small>{badge}</small>
                    {entry.statusLabel ? <small style={{ background: '#9b8ca1', marginLeft: 4 }}>{entry.statusLabel}</small> : null}
                  </th>
                  <td>{wlText}</td>
                  <td>{formatMaybeNumber(entry.gamesPlayed)}</td>
                  <td>{wr !== null ? <>{wr.toFixed(1)}<small>%</small></> : '—'}</td>
                  <td>{formatMaybeNumber(entry.bestScore)}</td>
                  <td>{formatMaybeNumber(entry.balance)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!entries.length && (
          <p className="dph-leaderboard-message">
            {embedded ? '暂无对局记录，完成一局或加入局域网房间后自动同步。' : '当前为独立预览模式，暂无战绩。'}
          </p>
        )}
      </div>
      <p className="dph-leaderboard-note">点击列名切换升序 / 降序 · 来源徽章区分「本机」「当前房间」「局域网」</p>
    </section>
  </div>;
}
`);

  // 18. 更新 src/components/RoundConclusion.tsx：暂停时冻结过场定时器。
  let roundConclusion = readStageFile(stageDir, 'src/components/RoundConclusion.tsx');
  roundConclusion = replaceExact(
    roundConclusion,
    `import VictoryEffect from './dph/VictoryEffect';`,
    `import VictoryEffect from './dph/VictoryEffect';\nimport { useOpsDeckStore } from '@/lib/opsdeckBridge';`,
    'src/components/RoundConclusion.tsx (import)',
  );
  roundConclusion = replaceExact(
    roundConclusion,
    `  const [step, setStep] = useState(0);`,
    `  const [step, setStep] = useState(0);\n  const paused = useOpsDeckStore((s) => s.control.paused || s.control.stealth);`,
    'src/components/RoundConclusion.tsx (paused state)',
  );
  roundConclusion = replaceExact(
    roundConclusion,
    `  useEffect(() => {\n    if (blocked || finished) return;\n    const timer = setTimeout(() => setStep(value => value + 1), duration);\n    return () => clearTimeout(timer);\n  }, [blocked, finished, step, duration]);`,
    `  useEffect(() => {\n    if (blocked || finished || paused) return;\n    const timer = setTimeout(() => setStep(value => value + 1), duration);\n    return () => clearTimeout(timer);\n  }, [blocked, finished, paused, step, duration]);`,
    'src/components/RoundConclusion.tsx (effect)',
  );
  writeStageFile(stageDir, 'src/components/RoundConclusion.tsx', roundConclusion);

  // 19. 更新 src/components/ResultModal.tsx：保留原画风与得分明细，新增云豆结算、成就与永久记牌器提示、联机返回/房主重开。
  writeStageFile(stageDir, 'src/components/ResultModal.tsx', `import { dphAsset } from '@/config/dphTheme';
// 游戏结算弹窗（保留原版胜负立绘与倍率明细，接入宿主云豆结算 / 成就 / 局域网离开与房主重开）。
import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Trophy, Skull, Home, Crown, Sprout, RotateCw, Coins, Award, Lock } from 'lucide-react';
import type { GameState } from '@shared/types';
import { dealKey } from '@shared/dealPresentation';
import { useGameStore } from '@/store/gameStore';
import { useThemeStore } from '@/store/themeStore';
import { cn } from '@/lib/utils';
import { sound } from '@/lib/soundManager';
import { isEmbedded, sendLeaveRoom, sendRestartOnline, useOpsDeckStore } from '@/lib/opsdeckBridge';

interface ResultModalProps {
  state: GameState;
}

export default function ResultModal({ state }: ResultModalProps) {
  const navigate = useNavigate();
  const { mySeat, online, roomId, exitOnline, quitGame, startGame } = useGameStore();
  const isLight = useThemeStore((s) => s.theme === 'light');
  const ops = useOpsDeckStore();
  const embedded = isEmbedded();

  const isFinished = state.phase === 'finished' && !!state.result;
  const playerRole = state.players[mySeat]?.role;
  const playerWon =
    (playerRole === 'landlord' && state.result?.winner === 'landlord') ||
    (playerRole === 'peasant' && state.result?.winner === 'peasant');
  const playerScore = state.result?.scores[mySeat] ?? 0;

  const dKey = dealKey(state);
  const matchKey = online && roomId
    ? \`\${roomId}:\${ops.roundId ?? 0}:\${dKey}\`
    : \`\${state.gameId}:\${dKey}\`;
  const ack = ops.acksByMatchKey[matchKey] ?? (ops.lastAck?.matchKey === matchKey ? ops.lastAck : null);
  const tracker = ops.economy?.tracker;
  const canHostRestart = embedded && online && ops.myRole === 'host' && !ops.isSpectator;

  const handleExit = () => {
    if (online) {
      if (embedded) {
        sendLeaveRoom();
      } else {
        exitOnline();
        navigate('/lobby');
      }
    } else {
      quitGame();
      navigate('/');
    }
  };

  const handleRestart = () => {
    if (online) {
      if (canHostRestart) sendRestartOnline();
      return;
    }
    startGame();
  };

  useEffect(() => {
    if (!isFinished) return;
    if (ops.isSpectator) return;
    if (playerWon) sound.win();
    else sound.lose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFinished]);

  if (!isFinished) return null;

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className={cn(
          'fixed inset-0 z-50 flex items-center justify-center backdrop-blur-sm',
          isLight ? 'bg-amber-900/30' : 'bg-ink-900/80',
        )}
      >
        <motion.div
          initial={{ scale: 0.85, y: 30 }}
          animate={{ scale: 1, y: 0 }}
          transition={{ type: 'spring', duration: 0.5 }}
          className={cn(
            'relative px-10 py-8 max-w-2xl w-full mx-4 max-h-[90%] overflow-y-auto text-center rounded-2xl border',
            isLight
              ? (playerWon
                ? 'bg-gradient-to-br from-green-50/95 via-emerald-50/95 to-green-100/95 border-green-300/50 shadow-xl'
                : 'bg-gradient-to-br from-red-50/95 via-rose-50/95 to-red-100/95 border-red-300/50 shadow-xl')
              : 'shadow-2xl',
          )}
          style={!isLight ? {
            background: playerWon
              ? 'linear-gradient(160deg, rgba(15,96,72,0.9), rgba(10,77,58,0.9), rgba(6,51,38,0.95))'
              : 'linear-gradient(160deg, rgba(50,20,20,0.9), rgba(30,15,15,0.9), rgba(15,10,10,0.95))',
            borderColor: playerWon ? 'rgba(212,175,55,0.5)' : 'rgba(200,16,46,0.4)',
          } : undefined}
        >
          <img className="dph-result-art" src={dphAsset(\`result/\${playerWon ? 'win' : 'lose'}.png\`)} alt={playerWon ? '已经没有人可以阻挡我了！' : '可恶就差一点点！'} />
          <motion.div
            initial={{ scale: 0, rotate: -30 }}
            animate={{ scale: 1, rotate: 0 }}
            transition={{ delay: 0.2, type: 'spring' }}
            className="mx-auto mb-3 w-16 h-16 rounded-full flex items-center justify-center"
            style={{
              background: playerWon
                ? 'radial-gradient(circle, rgba(212,175,55,0.35), transparent)'
                : 'radial-gradient(circle, rgba(200,16,46,0.25), transparent)',
            }}
          >
            {playerWon ? (
              <Trophy className={cn('w-10 h-10', isLight ? 'text-amber-600' : 'text-gold-400')} />
            ) : (
              <Skull className={cn('w-10 h-10', isLight ? 'text-red-500' : 'text-vermilion-400')} />
            )}
          </motion.div>

          <motion.h2
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.3 }}
            className={cn(
              'font-display text-5xl mb-2',
              isLight ? (playerWon ? 'text-green-700' : 'text-red-600') : (playerWon ? 'text-gold-gradient text-shadow-gold' : 'text-vermilion-400'),
            )}
          >
            {ops.isSpectator ? (state.result.winner === 'landlord' ? '地主胜' : '农民胜') : (playerWon ? '胜利' : '失败')}
          </motion.h2>

          <div className={cn(
            'flex items-center justify-center gap-2 mb-4 text-sm',
            isLight ? 'text-amber-800/70' : 'text-ivory/70',
          )}>
            {ops.isSpectator ? (
              <span>观战视角</span>
            ) : playerRole === 'landlord' ? (
              <>
                <Crown className={cn('w-4 h-4', isLight ? 'text-amber-600' : 'text-gold-400')} />
                <span>地主</span>
              </>
            ) : (
              <>
                <Sprout className={cn('w-4 h-4', isLight ? 'text-green-600' : 'text-felt-700')} />
                <span>农民</span>
              </>
            )}
            <span className={isLight ? 'text-amber-800/40' : 'text-ivory/40'}>·</span>
            <span>{state.result.winner === 'landlord' ? '地主获胜' : '农民获胜'}</span>
          </div>

          {/* 得分明细 */}
          <div className={cn(
            'rounded-xl p-4 mb-4 space-y-1.5',
            isLight ? 'bg-white/60' : 'bg-ink-900/50',
          )}>
            <div className="flex justify-between items-center text-sm">
              <span className={cn(isLight ? 'text-amber-900/60' : 'text-ivory/60')}>底分 × 叫分 × 炸弹 × 春天</span>
              <span className={cn('font-main', isLight ? 'text-amber-800' : 'text-gold-400')}>{state.multiplier.total}</span>
            </div>
            {!ops.isSpectator && (
              <div className={cn(
                'border-t pt-2 flex justify-between items-center',
                isLight ? 'border-amber-700/20' : 'border-gold-600/20',
              )}>
                <span className={cn('text-sm', isLight ? 'text-amber-900/70' : 'text-ivory/70')}>你的得分</span>
                <span className={cn(
                  'font-display text-2xl',
                  playerScore > 0 ? (isLight ? 'text-green-600' : 'text-gold-400') : (isLight ? 'text-red-500' : 'text-vermilion-400'),
                )}>
                  {playerScore > 0 ? '+' : ''}{playerScore}
                </span>
              </div>
            )}
          </div>

          {/* 云豆结算（仅宿主嵌入且非观战） */}
          {embedded && !ops.isSpectator && (
            <div className={cn(
              'rounded-xl p-4 mb-5 space-y-2 text-left text-sm border',
              isLight ? 'bg-amber-50/80 border-amber-400/40 text-amber-900' : 'bg-ink-900/60 border-gold-500/30 text-ivory/90',
            )}>
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-medium"><Coins className="w-4 h-4 text-amber-400" /> 云豆结算</span>
                {ack ? (
                  <span className={cn('font-display text-xl', ack.beanDelta >= 0 ? (isLight ? 'text-green-700' : 'text-gold-300') : (isLight ? 'text-red-600' : 'text-vermilion-300'))}>
                    {ack.beanDelta >= 0 ? '+' : ''}{ack.beanDelta} 豆
                  </span>
                ) : (
                  <span className="text-xs opacity-60">结算同步中…</span>
                )}
              </div>
              {ack && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs opacity-80">
                  <span>当前余额：{ack.balanceAfter} 云豆</span>
                  {!online && <span>今日单机剩余额度：{ack.dailySoloRemaining} 豆</span>}
                </div>
              )}
              {ack && ack.unlockedAchievements.length > 0 && (
                <div className="pt-1.5 border-t border-white/10 space-y-1">
                  {ack.unlockedAchievements.map((a) => (
                    <div key={a.id} className="flex items-center justify-between text-xs text-amber-300">
                      <span className="inline-flex items-center gap-1"><Award className="w-3.5 h-3.5" /> 解锁成就：{a.title}</span>
                      <span>+{a.reward} 豆</span>
                    </div>
                  ))}
                </div>
              )}
              {ack && ack.newlyUnlockedFeatures.length > 0 && (
                <div className="text-xs text-emerald-300">
                  新解锁功能：{ack.newlyUnlockedFeatures.join('、')}
                </div>
              )}
              {tracker && !tracker.permanent && (
                <div className="pt-1.5 border-t border-white/10 flex items-center gap-1.5 text-xs opacity-75">
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                  <span>永久记牌器进度：胜 {tracker.wins}/{tracker.unlockWins} 局，或余额 {tracker.balance}/{tracker.unlockBalance} 豆</span>
                </div>
              )}
            </div>
          )}

          {/* 操作按钮 */}
          <div className="flex gap-3 justify-center">
            {(!online || canHostRestart) && (
              <button onClick={handleRestart} className="btn-gold">
                <RotateCw className="w-5 h-5" />
                {online ? '再来一局' : '再开一局'}
              </button>
            )}
            <button onClick={handleExit} className={(online && !canHostRestart) ? 'btn-gold' : 'btn-ghost'}>
              <Home className="w-5 h-5" />
              {online ? '返回房间' : '返回大厅'}
            </button>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
`);

  // 20. 更新 src/pages/Home.tsx：SPA 链接、好友同桌桥接、云豆余额徽章、纯前端保存提示。
  let home = readStageFile(stageDir, 'src/pages/Home.tsx');
  home = replaceExact(
    home,
    `import { useNavigate } from 'react-router-dom';
import { ArrowRight, BookOpen, Check, ChevronRight, Globe, Settings, Trophy, Volume2, VolumeX, X } from 'lucide-react';`,
    `import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, BookOpen, Check, ChevronRight, Coins, Globe, Settings, Trophy, Volume2, VolumeX, X } from 'lucide-react';`,
    'src/pages/Home.tsx (imports)',
  );
  home = replaceExact(
    home,
    `import { DPH_THEME, DPH_MODES, DPH_DIFFICULTIES } from '@/config/dphTheme';`,
    `import { DPH_THEME, DPH_MODES, DPH_DIFFICULTIES } from '@/config/dphTheme';
import { isEmbedded, sendOpenLanLobby, useOpsDeckStore } from '@/lib/opsdeckBridge';`,
    'src/pages/Home.tsx (bridge import)',
  );
  home = replaceExact(
    home,
    `  const { username, gender, setProfile } = useUserStore();`,
    `  const { username, gender, setProfile } = useUserStore();
  const economy = useOpsDeckStore((s) => s.economy);
  const embedded = isEmbedded();`,
    'src/pages/Home.tsx (economy)',
  );
  home = replaceExact(
    home,
    `    } catch { setProfileError('保存失败，请确认游戏服务已启动后重试。'); }`,
    `    } catch { setProfileError('保存失败，请重试。'); }`,
    'src/pages/Home.tsx (saveProfile error)',
  );
  home = replaceExact(
    home,
    `      <a className="dph-brand" href="/" aria-label="斗地主首页"><span>♠</span><div>斗地主<small>一 起 好 好 玩 牌</small></div></a>
      <div className="dph-header-right">`,
    `      <Link className="dph-brand" to="/" aria-label="斗地主首页"><span>♠</span><div>斗地主<small>一 起 好 好 玩 牌</small></div></Link>
      <div className="dph-header-right">
        {embedded && economy && (
          <div className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium border border-[#c19457]/40 bg-[#fff8] text-[#5e4526]">
            <Coins size={14} className="text-[#c19457]" />
            <span>{economy.balance} 云豆</span>
            {economy.hasOverdueLoan && <span className="ml-1 rounded bg-red-600/90 px-1.5 py-0.5 text-[10px] text-white">逾期</span>}
          </div>
        )}`,
    'src/pages/Home.tsx (header)',
  );
  home = replaceExact(
    home,
    `        {error && <div className="dph-error" role="alert">{error}，请确认游戏服务已启动后重试。</div>}`,
    `        {error && <div className="dph-error" role="alert">{error}</div>}`,
    'src/pages/Home.tsx (error banner)',
  );
  home = replaceExact(
    home,
    `        <button className="dph-online" onClick={() => { if (!username) { setPanel('profile'); return; } sound.ensureBgm('Welcome'); navigate('/lobby'); }}><Globe size={17} /><span>好友同桌<small>创建房间，邀请朋友一起玩</small></span><ArrowRight size={18} /></button>`,
    `        <button className="dph-online" onClick={() => { if (embedded) { sound.ensureBgm('Welcome'); sendOpenLanLobby(mode, difficulty); return; } if (!username) { setPanel('profile'); return; } sound.ensureBgm('Welcome'); navigate('/lobby'); }}><Globe size={17} /><span>好友同桌<small>创建房间，邀请朋友一起玩</small></span><ArrowRight size={18} /></button>`,
    'src/pages/Home.tsx (online button)',
  );
  writeStageFile(stageDir, 'src/pages/Home.tsx', home);

  // 21. 更新 src/pages/Game.tsx：match-start/match-result 上报与去重、本地战绩同步、观战只读、联机返回房间、零 HTTP 轮询、冻结暂停态。
  let gamePage = readStageFile(stageDir, 'src/pages/Game.tsx');
  gamePage = replaceExact(
    gamePage,
    `import * as onlineApi from '@/lib/onlineApi';
import { useDeviceStore } from '@/store/deviceStore';`,
    `import { useDeviceStore } from '@/store/deviceStore';
import {
  isEmbedded,
  sendLeaveRoom,
  sendMatchResult,
  sendMatchStart,
  sendStatsUpdate,
  useOpsDeckStore,
} from '@/lib/opsdeckBridge';
import { recordLocalGame } from '@/lib/ddzLocalStats';
import { currentUsername } from '@/store/userStore';`,
    'src/pages/Game.tsx (imports)',
  );
  gamePage = replaceExact(
    gamePage,
    `  const seatChats = useGameStore((s) => s.seatChats);

  useEffect(() => {
    if (!gameId) navigate('/');
  }, [gameId, navigate]);`,
    `  const seatChats = useGameStore((s) => s.seatChats);
  const ops = useOpsDeckStore();
  const embedded = isEmbedded();
  const sentStarts = useRef(new Set<string>());
  const sentResults = useRef(new Set<string>());

  useEffect(() => {
    if (!gameId && !online) navigate('/');
  }, [gameId, online, navigate]);`,
    'src/pages/Game.tsx (ops refs)',
  );
  gamePage = replaceExact(
    gamePage,
    `  // 联机模式：进入联机后启动 WS 订阅；组件卸载时停止
  useEffect(() => {
    if (!online || !roomId) return;
    wsStart();
    return () => wsStop();
  }, [online, roomId, wsStart, wsStop]);

  // 联机模式：轮询同步对局状态（仅在 WS 未连上时启用，作为兜底）
  const prevOnlineGameId = useRef<string | null>(null);
  // 发牌动画已播放过的 gameId，避免同一局 gameId 空窗后恢复时重播发牌/癞子动画
  const dealtGameIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!online || !roomId || wsConnected) return;
    let alive = true;
    const tick = async () => {
      try {
        const rs = await onlineApi.fetchRoomState(roomId!);
        if (alive && rs.state) syncOnlineState(rs.state);
      } catch { /* 服务器暂时不可达，下一轮重试 */ }
    };
    tick();
    const iv = setInterval(tick, 1500);
    return () => { alive = false; clearInterval(iv); };
  }, [online, roomId, wsConnected, syncOnlineState]);`,
    `  // 宿主嵌入模式下完全由 ddz:lan-event 驱动，不再发起 WS 或 HTTP 轮询。
  useEffect(() => {
    if (embedded || !online || !roomId) return;
    wsStart();
    return () => wsStop();
  }, [embedded, online, roomId, wsStart, wsStop]);

  // 发牌动画已播放过的 gameId，避免同一局恢复时重播发牌/癞子动画
  const prevOnlineGameId = useRef<string | null>(null);
  const dealtGameIdRef = useRef<string | null>(null);
  void wsConnected;
  void syncOnlineState;

  // 上报开局 ddz:match-start（按 dealKey 去重；观战与历史重放阶段不发送）
  useEffect(() => {
    if (!embedded || !state || !currentDealKey) return;
    if (ops.isSpectator || ops.inRecoveredReplay || state.phase === 'finished') return;
    if (sentStarts.current.has(currentDealKey)) return;
    sentStarts.current.add(currentDealKey);
    const matchKey = online && roomId
      ? \`\${roomId}:\${ops.roundId ?? 0}:\${currentDealKey}\`
      : \`\${state.gameId}:\${currentDealKey}\`;
    sendMatchStart(matchKey, currentDealKey, online);
  }, [embedded, state, currentDealKey, ops.isSpectator, ops.inRecoveredReplay, ops.roundId, online, roomId]);

  // 上报结算 ddz:match-result 与本地颗粒度战绩（按 matchKey 去重；观战与历史重放阶段不发送）
  useEffect(() => {
    if (!state || state.phase !== 'finished' || !state.result || !currentDealKey) return;
    if (ops.isSpectator || ops.inRecoveredReplay) return;
    const matchKey = online && roomId
      ? \`\${roomId}:\${ops.roundId ?? 0}:\${currentDealKey}\`
      : \`\${state.gameId}:\${currentDealKey}\`;
    if (sentResults.current.has(matchKey)) return;
    sentResults.current.add(matchKey);

    const role = (state.players[mySeat]?.role === 'landlord' ? 'landlord' : 'peasant') as 'landlord' | 'peasant';
    const won = role === state.result.winner;
    const score = state.result.scores[mySeat] ?? 0;
    const updatedStats = recordLocalGame(currentUsername() || ops.myName || undefined, role, won, score);
    useGameStore.setState({ stats: updatedStats });

    if (embedded) {
      sendMatchResult({
        matchKey,
        outcome: won ? 'win' : 'loss',
        score,
        multiplier: state.multiplier.total,
        difficulty: state.difficulty,
        role,
        isOnline: online,
        gameMode: state.mode,
      });
      sendStatsUpdate({
        gamesPlayed: updatedStats.gamesPlayed,
        wins: updatedStats.wins,
        losses: updatedStats.losses,
      });
    }
  }, [embedded, state, currentDealKey, ops.isSpectator, ops.inRecoveredReplay, ops.roundId, ops.myName, online, roomId, mySeat]);`,
    'src/pages/Game.tsx (lan sync + match reporting)',
  );
  gamePage = replaceExact(
    gamePage,
    `  // 联机模式：进入新对局时播放一次发牌动画（严格按 gameId 变化；避免 isDealing 重入导致动画重播）
  useEffect(() => {
    if (!online) return;`,
    `  // 联机模式：进入新对局时播放一次发牌动画（重放恢复阶段跳过）
  useEffect(() => {
    if (!online || ops.inRecoveredReplay) return;`,
    'src/pages/Game.tsx (onlineDeal replay guard)',
  );
  gamePage = replaceExact(
    gamePage,
    `  const isPlayerTurn = state.currentSeat === mySeat && !isPlayingSnapshots && !isDealing && !isRevealingMenzhua && bottomInFlight.length === 0 && !crownPending && !waitingForBottomTransfer;`,
    `  const isPlayerTurn = !ops.isSpectator && !ops.inRecoveredReplay && !ops.control.paused && state.currentSeat === mySeat && !isPlayingSnapshots && !isDealing && !isRevealingMenzhua && bottomInFlight.length === 0 && !crownPending && !waitingForBottomTransfer;`,
    'src/pages/Game.tsx (isPlayerTurn guard)',
  );
  gamePage = replaceExact(
    gamePage,
    `        <button
          onClick={() => { quitGame(); navigate('/'); }}
          className={cn(
            'ddz-table-tool inline-flex items-center gap-1 rounded-xl px-3 py-2 border text-sm transition-all duration-200',
            isLight
              ? 'border-amber-700/30 text-amber-800 bg-white/50 hover:bg-amber-100/50'
              : 'border-gold-600/40 text-gold-400 bg-ink-600/40 hover:border-gold-500 hover:text-gold-300',
          )}
        >
          <ArrowLeft className="w-4 h-4" />
          返回
        </button>`,
    `        <button
          onClick={() => {
            if (online && embedded) sendLeaveRoom();
            else { quitGame(); navigate('/'); }
          }}
          className={cn(
            'ddz-table-tool inline-flex items-center gap-1 rounded-xl px-3 py-2 border text-sm transition-all duration-200',
            isLight
              ? 'border-amber-700/30 text-amber-800 bg-white/50 hover:bg-amber-100/50'
              : 'border-gold-600/40 text-gold-400 bg-ink-600/40 hover:border-gold-500 hover:text-gold-300',
          )}
        >
          <ArrowLeft className="w-4 h-4" />
          {online ? '返回房间' : '返回'}
        </button>`,
    'src/pages/Game.tsx (back button)',
  );
  gamePage = replaceExact(
    gamePage,
    `          {/* 癞子多解：选牌可构成多种牌型时显示牌型选择栏（非自己回合也可预选） */}
          {state.phase === 'playing' && <PlayChoiceBar />}`,
    `          {/* 癞子多解：选牌可构成多种牌型时显示牌型选择栏（观战隐藏） */}
          {state.phase === 'playing' && !ops.isSpectator && <PlayChoiceBar />}`,
    'src/pages/Game.tsx (PlayChoiceBar spectator)',
  );
  gamePage = replaceExact(
    gamePage,
    `            {/* 发语音入口 */}
            <button
              onClick={() => setShowChatPanel(true)}`,
    `            {/* 发语音入口（观战隐藏） */}
            {!ops.isSpectator && <button
              onClick={() => setShowChatPanel(true)}`,
    'src/pages/Game.tsx (chat button start)',
  );
  gamePage = replaceExact(
    gamePage,
    `              <Mic className="w-4 h-4" />
            </button>`,
    `              <Mic className="w-4 h-4" />
            </button>}`,
    'src/pages/Game.tsx (chat button end)',
  );
  gamePage = replaceExact(
    gamePage,
    `              disabled={isDealing || isRevealingMenzhua || state.phase === 'finished' || waitingForBottomTransfer || bottomInFlight.length > 0}`,
    `              disabled={ops.isSpectator || ops.control.paused || isDealing || isRevealingMenzhua || state.phase === 'finished' || waitingForBottomTransfer || bottomInFlight.length > 0}`,
    'src/pages/Game.tsx (hand disabled)',
  );
  gamePage = replaceExact(
    gamePage,
    `      {state.phase === 'finished' && state.result && <RoundConclusion key={state.gameId} state={state}
        blocked={specialPlays.some(effect => effect.key.startsWith(\`\${state.gameId}:\`))}
        onRevealSeat={revealRemainingSeat} />}`,
    `      {state.phase === 'finished' && state.result && !ops.inRecoveredReplay && <RoundConclusion key={state.gameId} state={state}
        blocked={specialPlays.some(effect => effect.key.startsWith(\`\${state.gameId}:\`))}
        onRevealSeat={revealRemainingSeat} />}`,
    'src/pages/Game.tsx (RoundConclusion replay guard)',
  );
  // 21b. 一屏锁死 + 桌面矮视口等比缩放 + 固定操作槽位（杜绝出牌/叫分/多牌型选择顶下手牌）
  gamePage = replaceExact(
    gamePage,
    `  const coarse = useDeviceStore((s) => s.coarse);
  const availW = useDeviceStore((s) => s.availW);
  const availH = useDeviceStore((s) => s.availH);
  const compact = coarse && availH < 560;
  let fitScale = 1;
  let fitX = 0;
  let fitY = 0;
  if (compact) {
    fitScale = Math.min(availW / GAME_DESIGN_W, availH / GAME_DESIGN_H);
    fitX = Math.max(0, (availW - GAME_DESIGN_W * fitScale) / 2);
    fitY = Math.max(0, (availH - GAME_DESIGN_H * fitScale) / 2);
  }`,
    `  const DESKTOP_MIN_W = 960;
  const DESKTOP_MIN_H = 640;
  const coarse = useDeviceStore((s) => s.coarse);
  const availW = useDeviceStore((s) => s.availW);
  const availH = useDeviceStore((s) => s.availH);
  const mobileCompact = coarse && availH < 560;
  const desktopCompact = !mobileCompact && availW > 0 && availH > 0 && (availH < DESKTOP_MIN_H || availW < DESKTOP_MIN_W);
  const compact = mobileCompact || desktopCompact;
  let fitScale = 1;
  let fitW = GAME_DESIGN_W;
  let fitH = GAME_DESIGN_H;
  let fitX = 0;
  let fitY = 0;
  if (mobileCompact) {
    fitScale = Math.min(availW / GAME_DESIGN_W, availH / GAME_DESIGN_H);
    fitX = Math.max(0, (availW - GAME_DESIGN_W * fitScale) / 2);
    fitY = Math.max(0, (availH - GAME_DESIGN_H * fitScale) / 2);
  } else if (desktopCompact) {
    fitScale = Math.min(1, availH / DESKTOP_MIN_H, availW / DESKTOP_MIN_W);
    fitW = availW / fitScale;
    fitH = availH / fitScale;
  }`,
    'src/pages/Game.tsx (desktop fit scale)',
  );
  gamePage = replaceExact(
    gamePage,
    `      'dph-table min-h-screen flex flex-col relative overflow-hidden',`,
    `      'dph-table h-screen flex flex-col relative overflow-hidden',`,
    'src/pages/Game.tsx (table h-screen)',
  );
  gamePage = replaceExact(
    gamePage,
    `        {/* AI 座位区 + 出牌区 */}
        <div className="flex justify-between items-start px-8 pt-4 z-10">`,
    `        {/* AI 座位区 + 出牌区 */}
        <div className="ddz-top-seats flex justify-between items-start px-6 pt-2 z-10 shrink-0">`,
    'src/pages/Game.tsx (top seats class)',
  );
  gamePage = replaceExact(
    gamePage,
    `        {/* 玩家出牌区 + 操作区 */}
        <div className="flex flex-col items-center gap-2 pb-2 z-30 min-h-[60px]">
          <SeatPlayArea
            gameId={state.gameId} seat={mySeat}
            suspended={suspendTablePlays}
            bidResult={bidResult(mySeat)}
            onPlayStart={handlePlayStart}
            remainingHand={hasRevealedHand(mySeat) ? player.hand : undefined} laiziRanks={laiziRanks}
            play={state.seatLastPlays[mySeat] ?? null}
            isPassing={seatIsPassing(mySeat)}
            position="bottom"
          />
          {state.phase === 'menzhuaChoice' && isPlayerTurn && <MenzhuaChoicePanel />}
          {state.phase === 'bidding' && isPlayerTurn && <BidPanel />}
          {/* 癞子多解：选牌可构成多种牌型时显示牌型选择栏（观战隐藏） */}
          {state.phase === 'playing' && !ops.isSpectator && <PlayChoiceBar />}
          {state.phase === 'playing' && isPlayerTurn && <ActionBar />}
          {isPlayingSnapshots && (
            <div className={cn(
              'text-sm font-body animate-pulse',
              isLight ? 'text-amber-100' : 'text-gold-400/60',
            )}>
              {state.phase === 'menzhuaChoice' ? 'AI 正在选择...' : state.phase === 'bidding' ? 'AI 正在叫分...' : 'AI 正在出牌...'}
            </div>
          )}
        </div>`,
    `        {/* 玩家出牌区 + 固定高度操作槽位（避免到我回合/叫分/多牌型选择顶动底部手牌） */}
        <div className="ddz-player-zone">
          <div className="ddz-player-play-slot">
            <SeatPlayArea
              gameId={state.gameId} seat={mySeat}
              suspended={suspendTablePlays}
              bidResult={bidResult(mySeat)}
              onPlayStart={handlePlayStart}
              remainingHand={hasRevealedHand(mySeat) ? player.hand : undefined} laiziRanks={laiziRanks}
              play={state.seatLastPlays[mySeat] ?? null}
              isPassing={seatIsPassing(mySeat)}
              position="bottom"
            />
          </div>
          <div className="ddz-player-action-slot">
            {state.phase === 'menzhuaChoice' && isPlayerTurn && <div className="ddz-bid-overlay"><MenzhuaChoicePanel /></div>}
            {state.phase === 'bidding' && isPlayerTurn && <div className="ddz-bid-overlay"><BidPanel /></div>}
            {/* 癞子多解：悬浮于操作栏上方，避免出现/消失时产生位移 */}
            {state.phase === 'playing' && !ops.isSpectator && <div className="ddz-choice-overlay"><PlayChoiceBar /></div>}
            {state.phase === 'playing' && isPlayerTurn && <ActionBar />}
            {isPlayingSnapshots && (
              <div className={cn(
                'text-sm font-body animate-pulse pb-2',
                isLight ? 'text-amber-100' : 'text-gold-400/60',
              )}>
                {state.phase === 'menzhuaChoice' ? 'AI 正在选择...' : state.phase === 'bidding' ? 'AI 正在叫分...' : 'AI 正在出牌...'}
              </div>
            )}
          </div>
        </div>`,
    'src/pages/Game.tsx (fixed player zone)',
  );
  gamePage = replaceExact(
    gamePage,
    `        <div className="flex items-center justify-between mb-1">`,
    `        <div className="ddz-hand-header flex items-center justify-between mb-1">`,
    'src/pages/Game.tsx (hand header class)',
  );
  gamePage = replaceExact(
    gamePage,
    `  return (
    <div
      className={cn('relative w-full h-full overflow-hidden', isLight ? 'bg-[#f5ecd7]' : 'bg-ink-900')}
      style={{ width: availW, height: availH }}
    >
      <div
        className="ddz-fit absolute overflow-hidden"
        style={{
          width: GAME_DESIGN_W,
          height: GAME_DESIGN_H,
          left: fitX,
          top: fitY,
          transform: \`scale(\${fitScale})\`,
          transformOrigin: 'top left',
        }}
      >`,
    `  return (
    <div
      className={cn('relative w-full h-full overflow-hidden', isLight ? 'bg-[#f5ecd7]' : 'bg-ink-900')}
      style={mobileCompact ? { width: availW, height: availH } : { width: '100%', height: '100%' }}
    >
      <div
        className="ddz-fit absolute overflow-hidden"
        style={{
          width: fitW,
          height: fitH,
          left: fitX,
          top: fitY,
          transform: \`scale(\${fitScale})\`,
          transformOrigin: 'top left',
        }}
      >`,
    'src/pages/Game.tsx (desktop fit container)',
  );
  writeStageFile(stageDir, 'src/pages/Game.tsx', gamePage);

  // 22. 更新 src/App.tsx：BrowserRouter → HashRouter，挂载时注册宿主导航桥接。
  let appTsx = readStageFile(stageDir, 'src/App.tsx');
  appTsx = replaceExact(
    appTsx,
    `import { BrowserRouter as Router, Routes, Route, Navigate } from "react-router-dom";`,
    `import { HashRouter as Router, Routes, Route, Navigate, useNavigate } from "react-router-dom";
import { initOpsDeckBridge, registerBridgeHandlers } from "@/lib/opsdeckBridge";`,
    'src/App.tsx (imports)',
  );
  appTsx = replaceExact(
    appTsx,
    `export default function App() {`,
    `function BridgeNavigator() {
  const navigate = useNavigate();
  useEffect(() => {
    registerBridgeHandlers({ onNavigate: (path) => navigate(path) });
  }, [navigate]);
  return null;
}

export default function App() {
  useEffect(() => { initOpsDeckBridge(); }, []);`,
    'src/App.tsx (BridgeNavigator)',
  );
  appTsx = replaceExact(
    appTsx,
    `        <Router>\n          <Routes>`,
    `        <Router>\n          <BridgeNavigator />\n          <Routes>`,
    'src/App.tsx (mount BridgeNavigator)',
  );
  writeStageFile(stageDir, 'src/App.tsx', appTsx);

  // 23. 更新 src/main.tsx：在 React 渲染前注册 postMessage 监听器并接线联机处理器，确保首条 ddz:init 零丢失。
  writeStageFile(stageDir, 'src/main.tsx', `import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import './dph.css';
import { initOpsDeckBridge, registerBridgeHandlers } from './lib/opsdeckBridge';
import { handleLanIncoming, handleOpsDeckInit, handleReplayDone } from './lib/ddzLanHost';

registerBridgeHandlers({
  onInit: handleOpsDeckInit,
  onLanIncoming: handleLanIncoming,
  onReplayDone: handleReplayDone,
});
initOpsDeckBridge();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
`);

  console.log('[info] 已完成纯前端引擎、桥接层、水印移除与离线资源补丁。');
}

function installDependencies(stageDir) {
  const env = {
    COREPACK_ENABLE_STRICT: '0',
    npm_config_manage_package_manager_versions: 'false',
  };
  const hasLock = fs.existsSync(path.join(stageDir, 'package-lock.json'));
  const cmd = hasLock
    ? 'npm ci --no-audit --no-fund --prefer-offline'
    : 'npm install --no-audit --no-fund --prefer-offline';
  console.log(`[info] 正在暂存目录安装构建依赖：${cmd}`);
  const first = runShellCommand(cmd, { cwd: stageDir, env, allowFail: true });
  if (first.status === 0) return;
  console.warn('[warn] 首次安装失败，清理重试一次（npm install --no-audit --no-fund）…');
  runShellCommand('npm install --no-audit --no-fund', { cwd: stageDir, env });
}

function buildDdz(stageDir, skipTsc) {
  const tscBin = path.join(stageDir, 'node_modules', 'typescript', 'bin', 'tsc');
  const viteBin = path.join(stageDir, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteBin)) {
    throw new Error('构建依赖缺失：未找到 vite');
  }
  if (!skipTsc) {
    if (!fs.existsSync(tscBin)) {
      throw new Error('构建依赖缺失：未找到 typescript');
    }
    console.log('[info] 执行 TypeScript 类型检查（tsc --noEmit）…');
    run(process.execPath, [tscBin, '--noEmit'], { cwd: stageDir });
  }
  console.log('[info] 执行 Vite 生产构建…');
  run(process.execPath, [viteBin, 'build'], { cwd: stageDir });
}

function copyLicenseToDist(stageDir, distDir) {
  const srcLicense = path.join(stageDir, 'LICENSE');
  if (!fs.existsSync(srcLicense)) {
    console.warn('[warn] 源码目录未找到 LICENSE，跳过复制 LICENSE-Midnight-Parlor.txt');
    return;
  }
  fs.copyFileSync(srcLicense, path.join(distDir, 'LICENSE-Midnight-Parlor.txt'));
  console.log('[info] 已复制 MPL-2.0 许可证至 dist/LICENSE-Midnight-Parlor.txt');
}

function patchAndAuditBuiltDist(distDir, strictCsp) {
  let cssRewrites = 0;
  let htmlRewrites = 0;
  let checkedCssUrls = 0;
  const brokenCssUrls = [];
  const rootRelativeHits = [];
  const cspHits = [];
  let totalNewFn = 0;
  let totalEval = 0;
  let totalWasm = 0;

  function walkRewrite(absDir) {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walkRewrite(absPath);
        continue;
      }
      if (!entry.isFile()) continue;

      const relPosix = path.relative(distDir, absPath).split(path.sep).join('/');
      const relDir = path.posix.dirname(relPosix);

      if (relPosix.endsWith('.css')) {
        const original = fs.readFileSync(absPath, 'utf8');
        const patched = original.replace(/url\(\s*(['"]?)\/(fonts|dph|cards|effects|themes|assets)\/([^)'"]+)\1\s*\)/g, (_m, quote, rootFolder, rest) => {
          cssRewrites++;
          const target = `${rootFolder}/${rest}`;
          let relativeTarget = path.posix.relative(relDir === '.' ? '' : relDir, target);
          if (!relativeTarget.startsWith('.')) relativeTarget = `./${relativeTarget}`;
          return `url(${quote}${relativeTarget}${quote})`;
        });
        if (patched !== original) fs.writeFileSync(absPath, patched, 'utf8');
      } else if (relPosix.endsWith('.html')) {
        const original = fs.readFileSync(absPath, 'utf8');
        let patched = original.replace(/((?:href|src)=["'])\/(fonts|dph|cards|effects|themes|assets|ico\.ico|icon-256\.png)/gi, (_m, prefix, rest) => {
          htmlRewrites++;
          return `${prefix}./${rest}`;
        });
        if (patched !== original) fs.writeFileSync(absPath, patched, 'utf8');
      }
    }
  }

  walkRewrite(distDir);
  console.log(`[info] dist 路径修正完成：CSS url() ${cssRewrites} 处，HTML 属性 ${htmlRewrites} 处`);

  // 审计 HTML（无内联脚本、无根相对资源链接）
  const indexPath = path.join(distDir, 'index.html');
  const indexHtml = fs.readFileSync(indexPath, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const scriptRe = /<script\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/script\s*>/gi;
  let match;
  while ((match = scriptRe.exec(indexHtml)) !== null) {
    const attrs = match[1] || '';
    const body = match[2] || '';
    if (!/(?:^|\s)src\s*=/i.test(attrs) && body.trim()) {
      throw new Error('dist/index.html 仍存在未移除的内联 <script>（违反 script-src \'self\'）');
    }
  }

  // 审计 CSS、HTML、JS
  const rootAttrRe = /\b(?:href|src|poster|data)\s*=\s*["']\/(?!\/)[^"']*/gi;
  const cssRootUrlRe = /url\(\s*["']?\/(?!\/)[^)'"]*/gi;
  const cssAnyUrlRe = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^)'"\s]+))\s*\)/gi;
  const watermarkRe = /Forever_XK|仅供学习交流/;
  const newFnRe = /\b(?:new\s+)?Function\s*\(/g;
  const evalRe = /(?<!\.)\beval\s*\(/g;
  const wasmRe = /\bWebAssembly\b/g;

  function countMatches(text, regex) {
    regex.lastIndex = 0;
    const m = text.match(regex);
    return m ? m.length : 0;
  }

  function walkAudit(absDir) {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walkAudit(absPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const relPosix = path.relative(distDir, absPath).split(path.sep).join('/');

      if (/\.html?$/i.test(entry.name)) {
        const html = fs.readFileSync(absPath, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
        const hits = html.match(rootAttrRe);
        if (hits?.length) rootRelativeHits.push(`${relPosix}: ${[...new Set(hits)].join(', ')}`);
      } else if (/\.css$/i.test(entry.name)) {
        const css = fs.readFileSync(absPath, 'utf8');
        if (watermarkRe.test(css)) {
          throw new Error(`dist/${relPosix} 仍包含已要求移除的水印文本`);
        }
        const rootHits = css.match(cssRootUrlRe);
        if (rootHits?.length) rootRelativeHits.push(`${relPosix}: ${[...new Set(rootHits)].join(', ')}`);
        if (/fonts\.googleapis\.com/i.test(css)) {
          throw new Error(`dist/${relPosix} 仍包含 Google Fonts 外网 @import`);
        }
        let uMatch;
        cssAnyUrlRe.lastIndex = 0;
        while ((uMatch = cssAnyUrlRe.exec(css)) !== null) {
          const rawUrl = (uMatch[1] ?? uMatch[2] ?? uMatch[3] ?? '').trim();
          if (!rawUrl || /^(?:data:|https?:|#|blob:)/i.test(rawUrl)) continue;
          const cleanUrl = rawUrl.split('?')[0].split('#')[0];
          const resolved = path.resolve(path.dirname(absPath), cleanUrl);
          checkedCssUrls++;
          if (!fs.existsSync(resolved)) {
            brokenCssUrls.push(`${relPosix} -> ${rawUrl} (missing: ${path.relative(distDir, resolved)})`);
          }
        }
      } else if (/\.(?:js|mjs)$/i.test(entry.name)) {
        const js = fs.readFileSync(absPath, 'utf8');
        const nf = countMatches(js, newFnRe);
        const ev = countMatches(js, evalRe);
        const wa = countMatches(js, wasmRe);
        if (nf > 0 || ev > 0 || wa > 0) {
          cspHits.push({ file: relPosix, newFunction: nf, eval: ev, webAssembly: wa });
          totalNewFn += nf;
          totalEval += ev;
          totalWasm += wa;
        }
      }
    }
  }

  walkAudit(distDir);

  if (rootRelativeHits.length > 0) {
    throw new Error(`dist 仍存在会导致子路径 404 的根相对引用：\n${rootRelativeHits.join('\n')}`);
  }
  if (brokenCssUrls.length > 0) {
    throw new Error(`dist CSS url() 存在失效引用：\n${brokenCssUrls.join('\n')}`);
  }
  console.log(`[info] CSS/HTML 路径审计通过：共核验 ${checkedCssUrls} 处 CSS url()，全部命中 dist 真实文件，0 处根相对引用，无内联脚本`);
  console.log(`[info] JS/MJS CSP 扫描完成：new Function=${totalNewFn}，eval=${totalEval}，WebAssembly=${totalWasm}`);
  if (cspHits.length > 0) {
    for (const h of cspHits) {
      const parts = [];
      if (h.newFunction > 0) parts.push(`new Function=${h.newFunction}`);
      if (h.eval > 0) parts.push(`eval=${h.eval}`);
      if (h.webAssembly > 0) parts.push(`WebAssembly=${h.webAssembly}`);
      console.log(`  [csp-report] ${h.file}: ${parts.join(', ')}`);
    }
    if (strictCsp) {
      throw new Error(`--strict-csp 检查未通过：命中 new Function=${totalNewFn}，eval=${totalEval}，WebAssembly=${totalWasm}`);
    }
  }
}

function validateSafeZipPath(relPosix) {
  if (!relPosix || relPosix.includes('\\') || relPosix.startsWith('/') || relPosix.endsWith('/')) {
    throw new Error(`ZIP 路径无效：${relPosix}`);
  }
  const parts = relPosix.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || /[. ]$/.test(part) || RESERVED_WIN_NAME_RE.test(part)) {
      throw new Error(`ZIP 路径段不安全：${relPosix}`);
    }
  }
  return relPosix;
}

function shouldSkipPackEntry(relPosix) {
  const parts = relPosix.split('/');
  if (parts.some(p => p === 'node_modules' || p === '.git' || p === '.DS_Store' || p === 'Thumbs.db')) return true;
  if (relPosix.toLowerCase().endsWith('.map')) return true;
  return false;
}

function collectDistFiles(distDir) {
  const files = [];
  function walk(rel) {
    const abs = rel ? path.join(distDir, rel) : distDir;
    const stat = fs.lstatSync(abs);
    if (stat.isSymbolicLink()) {
      throw new Error(`打包目录不允许包含符号链接：${rel}`);
    }
    if (stat.isDirectory()) {
      const children = fs.readdirSync(abs).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      for (const name of children) {
        const nextRel = rel ? `${rel}/${name}` : name;
        if (shouldSkipPackEntry(nextRel)) continue;
        walk(nextRel);
      }
      return;
    }
    if (!stat.isFile()) {
      throw new Error(`打包目录包含特殊文件：${rel}`);
    }
    if (shouldSkipPackEntry(rel)) return;
    const safeRel = validateSafeZipPath(rel);
    files.push({ rel: safeRel, abs });
  }

  walk('');
  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));

  const seenLower = new Set();
  for (const item of files) {
    const lower = item.rel.toLowerCase();
    if (seenLower.has(lower)) {
      throw new Error(`存在大小写冲突的重复路径：${item.rel}`);
    }
    seenLower.add(lower);
  }
  for (const item of files) {
    const parts = item.rel.split('/');
    for (let i = 1; i < parts.length; i++) {
      const prefix = parts.slice(0, i).join('/').toLowerCase();
      if (seenLower.has(prefix)) {
        throw new Error(`存在文件与目录同名冲突：${item.rel}`);
      }
    }
  }
  if (!files.some(f => f.rel === 'index.html')) {
    throw new Error('dist 目录缺少入口文件 index.html');
  }
  if (files.length > ZIP32_MAX_ENTRIES || files.length > MAX_PACK_FILES) {
    throw new Error(`文件数量超出上限（${Math.min(ZIP32_MAX_ENTRIES, MAX_PACK_FILES)}）：${files.length}`);
  }
  return files;
}

function writeAll(fd, buf, hash) {
  let pos = 0;
  while (pos < buf.length) {
    pos += fs.writeSync(fd, buf, pos, buf.length - pos);
  }
  if (hash) hash.update(buf);
}

function writeStoredZip(files, zipPath) {
  fs.mkdirSync(path.dirname(zipPath), { recursive: true });
  const tempPath = `${zipPath}.${crypto.randomUUID()}.tmp`;
  const fd = fs.openSync(tempPath, 'w');
  const sha = crypto.createHash('sha256');
  const centralParts = [];
  const ioBuf = Buffer.allocUnsafe(IO_CHUNK_BYTES);
  let offset = 0;

  try {
    for (const item of files) {
      const nameBuf = Buffer.from(item.rel, 'utf8');
      const isAscii = nameBuf.length === item.rel.length && [...nameBuf].every(b => b < 0x80);
      const flags = isAscii ? 0 : 0x0800;

      let size = 0;
      let crc = 0;
      let textBuf = null;
      if (TEXT_EXT_RE.test(item.rel)) {
        const raw = fs.readFileSync(item.abs);
        const normalized = Buffer.from(raw.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
        textBuf = normalized;
        size = normalized.length;
        crc = crc32Buffer(normalized);
      } else {
        const stat = fs.statSync(item.abs);
        size = stat.size;
        if (size > ZIP32_MAX_OFFSET) {
          throw new Error(`单个文件超过 ZIP32 4GiB 上限：${item.rel}`);
        }
        const inFd = fs.openSync(item.abs, 'r');
        try {
          let running = 0xffffffff;
          while (true) {
            const read = fs.readSync(inFd, ioBuf, 0, IO_CHUNK_BYTES, null);
            if (read === 0) break;
            running = crc32Update(running, ioBuf, read);
          }
          crc = (running ^ 0xffffffff) >>> 0;
        } finally {
          fs.closeSync(inFd);
        }
      }

      if (offset + 30 + nameBuf.length + size > ZIP32_MAX_OFFSET) {
        throw new Error('ZIP 总体积超过标准 ZIP32 4GiB 上限');
      }

      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(flags, 6);
      local.writeUInt16LE(0, 8); // method == 0 (STORED)
      local.writeUInt16LE(0, 10);
      local.writeUInt16LE(0, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(size, 18);
      local.writeUInt32LE(size, 22);
      local.writeUInt16LE(nameBuf.length, 26);
      local.writeUInt16LE(0, 28);

      const cd = Buffer.alloc(46);
      cd.writeUInt32LE(0x02014b50, 0);
      cd.writeUInt16LE(20, 4);
      cd.writeUInt16LE(20, 6);
      cd.writeUInt16LE(flags, 8);
      cd.writeUInt16LE(0, 10); // method == 0 (STORED)
      cd.writeUInt16LE(0, 12);
      cd.writeUInt16LE(0, 14);
      cd.writeUInt32LE(crc, 16);
      cd.writeUInt32LE(size, 20);
      cd.writeUInt32LE(size, 24);
      cd.writeUInt16LE(nameBuf.length, 28);
      cd.writeUInt16LE(0, 30);
      cd.writeUInt16LE(0, 32);
      cd.writeUInt16LE(0, 34);
      cd.writeUInt16LE(0, 36);
      cd.writeUInt32LE(0, 38);
      cd.writeUInt32LE(offset, 42);

      writeAll(fd, local, sha);
      writeAll(fd, nameBuf, sha);
      if (textBuf) {
        writeAll(fd, textBuf, sha);
      } else {
        const inFd = fs.openSync(item.abs, 'r');
        try {
          let remaining = size;
          while (remaining > 0) {
            const read = fs.readSync(inFd, ioBuf, 0, Math.min(IO_CHUNK_BYTES, remaining), null);
            if (read === 0) throw new Error(`读取文件提前结束：${item.rel}`);
            const slice = read === ioBuf.length ? ioBuf : ioBuf.subarray(0, read);
            writeAll(fd, slice, sha);
            remaining -= read;
          }
        } finally {
          fs.closeSync(inFd);
        }
      }

      centralParts.push(cd, nameBuf);
      offset += local.length + nameBuf.length + size;
    }

    const cdBuf = Buffer.concat(centralParts);
    if (offset + cdBuf.length + 22 > ZIP32_MAX_OFFSET) {
      throw new Error('ZIP 中央目录超过标准 ZIP32 4GiB 上限');
    }
    const totalSize = offset + cdBuf.length + 22;
    if (totalSize > MAX_PACK_SIZE) {
      throw new Error(`ZIP 总体积超过宿主上限（1 GiB）：${totalSize}`);
    }
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(cdBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    writeAll(fd, cdBuf, sha);
    writeAll(fd, eocd, sha);
    fs.closeSync(fd);
    fs.renameSync(tempPath, zipPath);
    return { size: totalSize, sha256: sha.digest('hex'), fileCount: files.length };
  } catch (err) {
    try { fs.closeSync(fd); } catch {}
    if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
    throw err;
  }
}

function readExact(fd, length, position) {
  const buf = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const read = fs.readSync(fd, buf, total, length - total, position + total);
    if (read === 0) throw new Error(`ZIP 读取越界：offset=${position}, need=${length}`);
    total += read;
  }
  return buf;
}

function verifyStoredZip(zipPath, manifest) {
  const stat = fs.statSync(zipPath);
  if (stat.size !== manifest.size || stat.size < 22) {
    throw new Error(`ZIP 大小校验失败：期望 ${manifest.size}，实际 ${stat.size}`);
  }

  const fd = fs.openSync(zipPath, 'r');
  try {
    const eocdOffset = stat.size - 22;
    const eocd = readExact(fd, 22, eocdOffset);
    if (eocd.readUInt32LE(0) !== 0x06054b50 || eocd.readUInt16LE(4) !== 0 || eocd.readUInt16LE(6) !== 0 || eocd.readUInt16LE(20) !== 0) {
      throw new Error('ZIP EOCD 头校验失败');
    }
    const entriesDisk = eocd.readUInt16LE(8);
    const entriesTotal = eocd.readUInt16LE(10);
    const cdSize = eocd.readUInt32LE(12);
    const cdOffset = eocd.readUInt32LE(16);
    if (entriesDisk !== entriesTotal || entriesTotal !== manifest.fileCount || cdOffset + cdSize !== eocdOffset) {
      throw new Error('ZIP 中央目录索引校验失败');
    }

    const cdBuf = readExact(fd, cdSize, cdOffset);
    const ioBuf = Buffer.allocUnsafe(IO_CHUNK_BYTES);
    const names = new Set();
    let cdCursor = 0;
    let localOffset = 0;

    for (let i = 0; i < entriesTotal; i++) {
      if (cdCursor + 46 > cdBuf.length || cdBuf.readUInt32LE(cdCursor) !== 0x02014b50) {
        throw new Error(`ZIP 中央目录项 ${i} 签名无效`);
      }
      const flags = cdBuf.readUInt16LE(cdCursor + 8);
      const method = cdBuf.readUInt16LE(cdCursor + 10);
      const crc = cdBuf.readUInt32LE(cdCursor + 16);
      const compSize = cdBuf.readUInt32LE(cdCursor + 20);
      const uncompSize = cdBuf.readUInt32LE(cdCursor + 24);
      const nameLen = cdBuf.readUInt16LE(cdCursor + 28);
      const extraLen = cdBuf.readUInt16LE(cdCursor + 30);
      const commentLen = cdBuf.readUInt16LE(cdCursor + 32);
      const extAttr = cdBuf.readUInt32LE(cdCursor + 38);
      const entryOffset = cdBuf.readUInt32LE(cdCursor + 42);
      const nextCd = cdCursor + 46 + nameLen;
      if (nextCd > cdBuf.length || method !== 0 || compSize !== uncompSize || extraLen !== 0 || commentLen !== 0 || extAttr !== 0 || entryOffset !== localOffset) {
        throw new Error(`ZIP 中央目录项 ${i} 属性不受支持或偏移不一致`);
      }
      if (flags !== 0 && flags !== 0x0800) {
        throw new Error(`ZIP 中央目录项 ${i} 标志位无效：${flags}`);
      }
      const name = validateSafeZipPath(cdBuf.subarray(cdCursor + 46, nextCd).toString('utf8'));
      if (shouldSkipPackEntry(name)) {
        throw new Error(`ZIP 不应包含被排除文件：${name}`);
      }
      const lower = name.toLowerCase();
      if (names.has(lower)) throw new Error(`ZIP 存在重复文件：${name}`);
      names.add(lower);

      const local = readExact(fd, 30 + nameLen, localOffset);
      if (
        local.readUInt32LE(0) !== 0x04034b50 ||
        local.readUInt16LE(6) !== flags ||
        local.readUInt16LE(8) !== 0 ||
        local.readUInt32LE(14) !== crc ||
        local.readUInt32LE(18) !== uncompSize ||
        local.readUInt32LE(22) !== uncompSize ||
        local.readUInt16LE(26) !== nameLen ||
        local.readUInt16LE(28) !== 0 ||
        local.subarray(30, 30 + nameLen).toString('utf8') !== name
      ) {
        throw new Error(`ZIP 本地文件头与中央目录不一致：${name}`);
      }

      let remaining = uncompSize;
      let dataPos = localOffset + 30 + nameLen;
      let running = 0xffffffff;
      while (remaining > 0) {
        const read = fs.readSync(fd, ioBuf, 0, Math.min(IO_CHUNK_BYTES, remaining), dataPos);
        if (read === 0) throw new Error(`ZIP 内容提前结束：${name}`);
        running = crc32Update(running, ioBuf, read);
        dataPos += read;
        remaining -= read;
      }
      const actualCrc = (running ^ 0xffffffff) >>> 0;
      if (actualCrc !== crc) {
        throw new Error(`ZIP CRC32 校验失败：${name}`);
      }

      localOffset = dataPos;
      cdCursor = nextCd;
    }

    if (cdCursor !== cdBuf.length || localOffset !== cdOffset || !names.has(manifest.entry.toLowerCase())) {
      throw new Error('ZIP 结构不完整或缺少入口文件');
    }

    const sha = crypto.createHash('sha256');
    let pos = 0;
    while (pos < stat.size) {
      const read = fs.readSync(fd, ioBuf, 0, Math.min(IO_CHUNK_BYTES, stat.size - pos), pos);
      if (read === 0) break;
      sha.update(read === ioBuf.length ? ioBuf : ioBuf.subarray(0, read));
      pos += read;
    }
    const actualSha = sha.digest('hex');
    if (actualSha !== manifest.sha256) {
      throw new Error(`ZIP SHA-256 校验失败：期望 ${manifest.sha256}，实际 ${actualSha}`);
    }
  } finally {
    fs.closeSync(fd);
  }
}

function writeJsonAtomic(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  fs.renameSync(tempPath, filePath);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const createdTempWork = !opts.workDir;
  const workDir = opts.workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'ddz-pack-build-'));
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(opts.outDir, { recursive: true });

  try {
    const sourceDir = acquireSource(opts, workDir);
    const version = deriveVersion(sourceDir, opts.version);
    const stageDir = path.join(workDir, 'stage');
    console.log(`[info] 复制斗地主源码至暂存构建目录：${stageDir}`);
    copyDdzStage(sourceDir, stageDir);
    patchStageSources(stageDir);
    installDependencies(stageDir);
    buildDdz(stageDir, opts.skipTsc);

    const distDir = path.join(stageDir, 'dist');
    if (!fs.existsSync(distDir)) {
      throw new Error(`构建完成后未找到输出目录：${distDir}`);
    }
    copyLicenseToDist(stageDir, distDir);
    patchAndAuditBuiltDist(distDir, opts.strictCsp);

    const files = collectDistFiles(distDir);
    const zipFileName = `${opts.packId}-${version}.zip`;
    const zipPath = path.join(opts.outDir, zipFileName);
    console.log(`[info] 正在打包 ${files.length} 个文件至无压缩 ZIP：${zipPath}`);
    const zipInfo = writeStoredZip(files, zipPath);

    const manifest = {
      schemaVersion: 1,
      packId: opts.packId,
      version,
      entry: 'index.html',
      file: zipFileName,
      size: zipInfo.size,
      sha256: zipInfo.sha256,
      fileCount: zipInfo.fileCount,
    };
    const manifestPath = path.join(opts.outDir, 'manifest.json');
    writeJsonAtomic(manifestPath, manifest);

    console.log('[info] 正在回读校验 ZIP 结构、method==0、CRC32 与 SHA-256…');
    verifyStoredZip(zipPath, manifest);

    console.log('[ok] 构建完成：');
    console.log(`  ZIP:      ${zipPath}`);
    console.log(`  Manifest: ${manifestPath}`);
    console.log(`  Version:  ${manifest.version}`);
    console.log(`  Files:    ${manifest.fileCount}`);
    console.log(`  Size:     ${manifest.size} bytes (${(manifest.size / 1048576).toFixed(2)} MiB)`);
    console.log(`  SHA-256:  ${manifest.sha256}`);
  } finally {
    if (createdTempWork) {
      removeDirSafe(workDir);
    }
  }
}

try {
  main();
} catch (err) {
  console.error(`[error] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
