import { GAMES_MANIFEST, type ThemeKey } from "./games";

export interface ThemeBrandConfig {
  appName: string;
  project: string;
  sidebarTitle: string;
  treeLabel: string;
  modeLabel: string;
  nickLabel: string;
  term1: string;
  term2: string;
  lang: string;
  icon: string;
  crumbPrefix: string;
  stealthCrumb: string;
  stealthTab: string;
  stealthTreeLabel: string;
  stealthFiles: string[];
  stealthLogs: string[];
  files: Record<string, string>;
}

function buildFilesMap(theme: ThemeKey): Record<string, string> {
  return Object.fromEntries(GAMES_MANIFEST.map((g) => [g.key, g.themeFiles[theme]]));
}

export const THEME_BRAND: Record<ThemeKey, ThemeBrandConfig> = {
  vscode: {
    appName: "Visual Studio Code",
    project: "workspace-bench",
    sidebarTitle: "EXPLORER: GAMES",
    treeLabel: `▾ SRC / CLASSIC-GAMES (${GAMES_MANIFEST.length})`,
    modeLabel: "▾ MATCH MODE (对战模式)",
    nickLabel: "git.user",
    term1: "TERMINAL",
    term2: "OUTPUT",
    lang: "TypeScript",
    icon: "TS",
    crumbPrefix: "src › classic-games › ",
    stealthCrumb: "src › gateway › middleware › RateLimiterService.ts",
    stealthTab: "RateLimiterService.ts",
    stealthTreeLabel: "▾ SRC / GATEWAY / MIDDLEWARE",
    stealthFiles: [
      "RateLimiterService.ts",
      "AuthMiddleware.ts",
      "RedisPoolClient.ts",
      "CircuitBreaker.ts",
      "MetricsExporter.ts"
    ],
    stealthLogs: [
      "[INFO] tsc --noEmit --watch started",
      "[OK] Found 0 errors. Watching for file changes.",
      "[INFO] Gateway healthcheck 200 OK (latency: 3.2ms)"
    ],
    files: buildFilesMap("vscode")
  },
  idea: {
    appName: "IntelliJ IDEA",
    project: "backend-core",
    sidebarTitle: "Project · backend-core",
    treeLabel: "▾ src/main/java/com/acme/core",
    modeLabel: "▾ Run Configuration",
    nickLabel: "user.name",
    term1: "Run",
    term2: "Build",
    lang: "Java 21",
    icon: "C",
    crumbPrefix: "com › acme › core › ",
    stealthCrumb: "src › main › java › com › acme › OrderSettlementService.java",
    stealthTab: "OrderSettlementService.java",
    stealthTreeLabel: "▾ src/main/java/com/acme/settlement",
    stealthFiles: [
      "OrderSettlementService.java",
      "LedgerRepository.java",
      "SettlementAuditClient.java",
      "OrderEntry.java",
      "SettlementSummary.java"
    ],
    stealthLogs: [
      "[INFO] SpringBootApplication : Started in 2.418 seconds (process running for 2.89)",
      "[INFO] HikariPool-1 - Start completed (maxPoolSize=20)",
      "[INFO] Tomcat started on port 8080 (http) with context path '/api'"
    ],
    files: buildFilesMap("idea")
  },
  design: {
    appName: "Figma",
    project: "Drafts / Design_System_v3",
    sidebarTitle: "Layers · Pages",
    treeLabel: `▾ Canvas Frames (${GAMES_MANIFEST.length})`,
    modeLabel: "▾ Prototype Mode",
    nickLabel: "Designer",
    term1: "Comments",
    term2: "Version History",
    lang: "Design",
    icon: "#",
    crumbPrefix: "# Artboard / ",
    stealthCrumb: "# Design System / Foundations v3.2 (Auto Layout)",
    stealthTab: "Foundations_v3.2",
    stealthTreeLabel: "▾ Design System Layers",
    stealthFiles: [
      "Foundations / Colors",
      "Typography Scale",
      "Components / Buttons",
      "Auto Layout Grid",
      "Icons / 24px Set"
    ],
    stealthLogs: [
      "Auto-save: All changes saved to Figma cloud",
      "Library publish check: 0 detached components"
    ],
    files: buildFilesMap("design")
  },
  jsdesign: {
    appName: "即时设计",
    project: "项目 / 移动端设计稿_V2.4",
    sidebarTitle: "图层 · 资源",
    treeLabel: `▾ 页面画板 (${GAMES_MANIFEST.length})`,
    modeLabel: "▾ 原型模式",
    nickLabel: "设计师",
    term1: "设计批注",
    term2: "版本记录",
    lang: "即时设计",
    icon: "❏",
    crumbPrefix: "❏ 画板 / ",
    stealthCrumb: "❏ 移动端设计规范 / 颜色与组件库 v2.4",
    stealthTab: "颜色与组件库_v2.4",
    stealthTreeLabel: "▾ 组件库图层",
    stealthFiles: [
      "品牌色板 / Color",
      "字体规范 / 苹方",
      "基础组件 / 按钮",
      "栅格系统 / 8px",
      "通用图标 / 24px"
    ],
    stealthLogs: [
      "即时设计云端已自动保存当前版本",
      "规范检测：所有组件均已对齐 8px 栅格"
    ],
    files: buildFilesMap("jsdesign")
  }
};

export const STEALTH_TS_CODE = `import { RedisClientType } from 'redis';
import { Logger } from '../utils/logger';

export interface RateLimitPolicy {
  windowMs: number;
  maxRequests: number;
  burstAllowance: number;
  keyPrefix: string;
}

export class RateLimiterService {
  private readonly logger = new Logger('RateLimiterService');

  constructor(
    private readonly redis: RedisClientType,
    private readonly policy: RateLimitPolicy
  ) {}

  public async evaluate(tenantId: string, routeKey: string) {
    const now = Date.now();
    const key = \`\${this.policy.keyPrefix}:\${tenantId}:\${routeKey}\`;
    const windowStart = now - this.policy.windowMs;
    const multi = this.redis.multi();
    multi.zRemRangeByScore(key, 0, windowStart);
    multi.zCard(key);
    multi.zAdd(key, { score: now, value: \`\${now}-\${Math.random().toString(36).slice(2, 8)}\` });
    multi.pExpire(key, this.policy.windowMs + 1000);
    const res = await multi.exec();
    const count = Number(res?.[1] ?? 0);
    const limit = this.policy.maxRequests + this.policy.burstAllowance;
    return { allowed: count < limit, remaining: Math.max(0, limit - count - 1) };
  }
}`;

export const STEALTH_JAVA_CODE = `package com.acme.core.settlement;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;

@Service
public class OrderSettlementService {

    private final LedgerRepository ledgerRepository;
    private final SettlementAuditClient auditClient;

    public OrderSettlementService(LedgerRepository ledgerRepository,
                                  SettlementAuditClient auditClient) {
        this.ledgerRepository = ledgerRepository;
        this.auditClient = auditClient;
    }

    @Transactional(rollbackFor = Exception.class)
    public SettlementSummary settleBatch(String merchantId, List<OrderEntry> entries) {
        BigDecimal grossAmount = BigDecimal.ZERO;
        BigDecimal feeTotal = BigDecimal.ZERO;

        for (OrderEntry entry : entries) {
            if (!entry.isEligibleForSettlement()) {
                continue;
            }
            BigDecimal fee = entry.getAmount().multiply(entry.getFeeRate());
            grossAmount = grossAmount.add(entry.getAmount());
            feeTotal = feeTotal.add(fee);
            ledgerRepository.markSettled(entry.getOrderId(), Instant.now());
        }

        BigDecimal netPayout = grossAmount.subtract(feeTotal);
        auditClient.recordBatch(merchantId, entries.size(), netPayout);
        return new SettlementSummary(merchantId, grossAmount, feeTotal, netPayout);
    }
}`;
