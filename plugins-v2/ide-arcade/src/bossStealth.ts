// 作者：Lethe；创建日期：2026-12-30。

export const BOSS_STEALTH_ACTION_TYPE = "boss_stealth";

export const MAX_CONTROL_SEQ = 1_000_000_000;
export const MAX_ROUND_ID = 1_000_000_000;

export interface BossStealthPayload {
  paused: boolean;
  controlSeq: number;
  roundId: number;
  ts: number;
}

export interface BossControlSnapshot {
  roundId: number;
  controlSeq: number;
  paused: boolean;
  ts: number;
}

export interface BossStealthDecision {
  accepted: boolean;
  paused: boolean;
  payload?: BossStealthPayload;
}

export interface BossControlReconcileResult {
  accepted: boolean;
  changed: boolean;
  paused: boolean;
}

function isValidRoundId(value: unknown, allowZero = true): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= (allowZero ? 0 : 1) &&
    value <= MAX_ROUND_ID
  );
}

function isValidControlSeq(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= MAX_CONTROL_SEQ
  );
}

function isValidTimestamp(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER
  );
}

export function parseBossStealthPayload(raw: unknown): BossStealthPayload | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.paused !== "boolean") return null;
  if (!isValidControlSeq(obj.controlSeq)) return null;
  if (!isValidRoundId(obj.roundId, true)) return null;
  if (!isValidTimestamp(obj.ts)) return null;
  return {
    paused: obj.paused,
    controlSeq: obj.controlSeq,
    roundId: obj.roundId,
    ts: obj.ts,
  };
}

/**
 * 严格解析权威快照中的房主老板键控制状态。
 */
export function parseBossControlSnapshot(raw: unknown): BossControlSnapshot | null {
  const payload = parseBossStealthPayload(raw);
  if (!payload) return null;
  return {
    roundId: payload.roundId,
    controlSeq: payload.controlSeq,
    paused: payload.paused,
    ts: payload.ts,
  };
}

export class BossStealthTracker {
  private _paused = false;
  private _latestControlSeq = 0;
  private _activeRoundId = 0;

  get isPaused(): boolean {
    return this._paused;
  }

  get latestControlSeq(): number {
    return this._latestControlSeq;
  }

  get activeRoundId(): number {
    return this._activeRoundId;
  }

  reset(): void {
    this._paused = false;
    this._latestControlSeq = 0;
    this._activeRoundId = 0;
  }

  setRound(roundId: number): void {
    const nextRound = isValidRoundId(roundId, true) ? roundId : 0;
    if (nextRound !== this._activeRoundId) {
      this._paused = false;
      this._latestControlSeq = 0;
      this._activeRoundId = nextRound;
    }
  }

  /**
   * 绑定合法回合号；仅当回合号变化时重置序号与暂停状态。
   */
  bindRound(roundId: number): void {
    if (!isValidRoundId(roundId, true)) return;
    if (roundId !== this._activeRoundId) {
      this._paused = false;
      this._latestControlSeq = 0;
      this._activeRoundId = roundId;
    }
  }

  nextOutgoing(paused: boolean, roundId: number, now = Date.now()): BossStealthPayload {
    const nextRound = isValidRoundId(roundId, true) ? roundId : 0;
    if (nextRound !== this._activeRoundId) {
      this._latestControlSeq = 0;
      this._activeRoundId = nextRound;
    }
    if (this._latestControlSeq < MAX_CONTROL_SEQ) {
      this._latestControlSeq += 1;
    }
    this._paused = paused;
    const ts = isValidTimestamp(now) ? now : Date.now();
    return {
      paused,
      controlSeq: this._latestControlSeq,
      roundId: this._activeRoundId,
      ts,
    };
  }

  acceptIncoming(
    fromPeerId: string,
    hostPeerId: string,
    raw: unknown,
    activeRoundId: number,
    outerRoundId?: number
  ): BossStealthDecision {
    if (!hostPeerId || fromPeerId !== hostPeerId) {
      return { accepted: false, paused: this._paused };
    }
    const payload = parseBossStealthPayload(raw);
    if (!payload) {
      return { accepted: false, paused: this._paused };
    }
    if (!isValidRoundId(activeRoundId, true)) {
      return { accepted: false, paused: this._paused };
    }
    if (typeof outerRoundId === "number") {
      if (!isValidRoundId(outerRoundId, true)) {
        return { accepted: false, paused: this._paused };
      }
      if (outerRoundId > 0 && payload.roundId !== outerRoundId) {
        return { accepted: false, paused: this._paused };
      }
    }
    if (activeRoundId > 0) {
      // 存在权威回合号时严格匹配当前回合，拒绝旧回合、未来回合及 0。
      if (payload.roundId !== activeRoundId) {
        return { accepted: false, paused: this._paused };
      }
      if (this._activeRoundId !== activeRoundId) {
        this.bindRound(activeRoundId);
      }
    } else {
      // 兼容旧链路：仅在 activeRoundId 为 0 且尚未绑定正回合时接受 roundId 为 0。
      if (payload.roundId !== 0 || this._activeRoundId !== 0) {
        return { accepted: false, paused: this._paused };
      }
    }
    if (payload.controlSeq <= this._latestControlSeq) {
      return { accepted: false, paused: this._paused };
    }
    this._latestControlSeq = payload.controlSeq;
    this._paused = payload.paused;
    return { accepted: true, paused: this._paused, payload };
  }

  /**
   * 按权威控制快照对齐本地暂停状态与控制序号。
   * allowSameSeq 为 true 时，允许无待提交命令的可信同序号快照幂等纠正本机显示。
   */
  reconcileSnapshot(
    snap: unknown,
    activeRoundId: number,
    allowSameSeq = false
  ): BossControlReconcileResult {
    if (!isValidRoundId(activeRoundId, true)) {
      return { accepted: false, changed: false, paused: this._paused };
    }
    const parsed = parseBossControlSnapshot(snap);
    if (!parsed) {
      return { accepted: false, changed: false, paused: this._paused };
    }
    const prevPaused = this._paused;
    if (activeRoundId > 0) {
      if (parsed.roundId !== activeRoundId) {
        return { accepted: false, changed: false, paused: this._paused };
      }
      if (this._activeRoundId !== activeRoundId) {
        this.bindRound(activeRoundId);
      }
    } else if (parsed.roundId !== 0 || this._activeRoundId !== 0) {
      return { accepted: false, changed: false, paused: this._paused };
    }
    if (allowSameSeq ? parsed.controlSeq < this._latestControlSeq : parsed.controlSeq <= this._latestControlSeq) {
      return { accepted: false, changed: false, paused: this._paused };
    }
    this._latestControlSeq = parsed.controlSeq;
    this._paused = parsed.paused;
    return {
      accepted: true,
      changed: prevPaused !== this._paused,
      paused: this._paused,
    };
  }

  forceLocal(paused: boolean, roundId?: number): void {
    this._paused = paused;
    if (typeof roundId === "number" && isValidRoundId(roundId, true)) {
      if (roundId !== this._activeRoundId) {
        this._latestControlSeq = 0;
        this._activeRoundId = roundId;
      }
    }
  }
}
