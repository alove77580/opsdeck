<!-- 作者：Lethe；创建日期：2026-12-30。 -->
<script setup lang="ts">
import { computed } from 'vue';
import IdeIcons from './IdeIcons.vue';
import {
  FIGMA_DESIGN_MAP,
  IDEA_FILES,
  JSDESIGN_DESIGN_MAP,
  VSCODE_FILES,
  type StealthCodeFile
} from './stealthData';
import { tokenizeCode, type SyntaxToken } from './syntaxHighlight';

const props = defineProps<{
  theme: 'vscode' | 'idea' | 'design' | 'jsdesign';
  fileId: string;
}>();

const emit = defineEmits<{
  (e: 'select-layer', id: string): void;
}>();

const isCodeTheme = computed(() => props.theme === 'idea' || props.theme === 'vscode');
const isIdea = computed(() => props.theme === 'idea');
const isJsDesign = computed(() => props.theme === 'jsdesign');

const activeFile = computed<StealthCodeFile>(() => {
  if (props.theme === 'idea') {
    return IDEA_FILES[props.fileId] ?? IDEA_FILES.VendorUserController;
  }
  return VSCODE_FILES[props.fileId] ?? VSCODE_FILES['RateLimiterService.ts'];
});

const tokenizedLines = computed<SyntaxToken[][]>(() =>
  tokenizeCode(activeFile.value.code, activeFile.value.lang)
);

interface DisplaySegment {
  kind: 'tok' | 'hint';
  text: string;
  cls: string;
}

interface EditorRow {
  lineNo: number;
  isActive: boolean;
  isFold: boolean;
  diff: 'add' | 'mod' | null;
  gutterIcon: 'spring' | 'endpoint' | 'run' | null;
  blameText: string | null;
  segments: DisplaySegment[];
  miniBars: { w: number; cls: string }[];
}

function insertInlineHint(
  tokens: SyntaxToken[],
  hint?: { after: string; text: string }
): DisplaySegment[] {
  if (!hint) {
    return tokens.map((tok) => ({ kind: 'tok', text: tok.text, cls: tok.cls }));
  }
  const full = tokens.map((t) => t.text).join('');
  const matchIdx = full.indexOf(hint.after);
  if (matchIdx === -1) {
    return tokens.map((tok) => ({ kind: 'tok', text: tok.text, cls: tok.cls }));
  }
  const insertAt = matchIdx + hint.after.length;
  const segments: DisplaySegment[] = [];
  let cursor = 0;
  let inserted = false;

  for (const tok of tokens) {
    const start = cursor;
    const end = cursor + tok.text.length;
    if (!inserted && insertAt > start && insertAt < end) {
      const splitOffset = insertAt - start;
      segments.push({ kind: 'tok', text: tok.text.slice(0, splitOffset), cls: tok.cls });
      segments.push({ kind: 'hint', text: hint.text, cls: '' });
      segments.push({ kind: 'tok', text: tok.text.slice(splitOffset), cls: tok.cls });
      inserted = true;
    } else {
      segments.push({ kind: 'tok', text: tok.text, cls: tok.cls });
      if (!inserted && insertAt === end) {
        segments.push({ kind: 'hint', text: hint.text, cls: '' });
        inserted = true;
      }
    }
    cursor = end;
  }

  return segments;
}

function buildMiniBars(tokens: SyntaxToken[]): { w: number; cls: string }[] {
  const bars: { w: number; cls: string }[] = [];
  for (const tok of tokens) {
    const len = tok.text.length;
    if (len === 0) continue;
    if (tok.cls === '') {
      const trimmed = tok.text.trim();
      if (trimmed.length === 0) {
        bars.push({ w: Math.min(28, len * 2), cls: 'mm-space' });
        continue;
      }
    }
    bars.push({
      w: Math.max(2, Math.min(40, Math.round(len * 2.1))),
      cls: tok.cls ? `mm-${tok.cls}` : 'mm-plain'
    });
  }
  return bars;
}

const editorRows = computed<EditorRow[]>(() => {
  const file = activeFile.value;
  const baseLine = file.startLine ?? 1;
  const foldSet = new Set(file.foldLines);

  return tokenizedLines.value.map((tokens, idx) => {
    const lineNo = baseLine + idx;
    const rawIcon = file.gutterIcons?.[lineNo] ?? null;
    return {
      lineNo,
      isActive: lineNo === file.activeLine,
      isFold: foldSet.has(lineNo),
      diff: file.diffLines[lineNo] ?? null,
      gutterIcon: isIdea.value ? rawIcon : null,
      blameText: file.gitBlameLine === lineNo ? (file.gitBlameText ?? null) : null,
      segments: insertInlineHint(tokens, file.inlineHints?.[lineNo]),
      miniBars: buildMiniBars(tokens)
    };
  });
});

function gutterIconName(kind: 'spring' | 'endpoint' | 'run'): string {
  if (kind === 'spring') return 'spring-bean';
  if (kind === 'endpoint') return 'http-endpoint';
  return 'run-gutter';
}

const rulerTicks = [0, 200, 400, 600, 800, 1000];

const selectedLayerId = computed<string>(() => {
  if (isJsDesign.value) {
    return props.fileId in JSDESIGN_DESIGN_MAP ? props.fileId : 'cn-mobile-home';
  }
  return props.fileId in FIGMA_DESIGN_MAP ? props.fileId : 'ios-home';
});

function selectLayer(id: string): void {
  emit('select-layer', id);
}

const figmaBars = [42, 58, 49, 71, 66, 84, 78, 92, 81, 96, 88, 100];
const cnLinePath = 'M 14 78 L 52 68 L 90 72 L 128 52 L 166 56 L 204 38 L 242 42 L 280 24 L 318 28 L 356 14';
const cnAreaPath = `${cnLinePath} L 356 96 L 14 96 Z`;
</script>

<template>
  <!-- ==================== 代码模式（IDEA / VS Code） ==================== -->
  <div
    v-if="isCodeTheme"
    class="stealth-code-editor"
    :class="isIdea ? 'is-idea' : 'is-vscode'"
  >
    <div class="code-scroll-pane">
      <div class="code-lines">
        <div
          v-for="row in editorRows"
          :key="row.lineNo"
          class="code-row"
          :class="{ 'is-active': row.isActive }"
        >
          <span class="gutter-lineno">{{ row.lineNo }}</span>
          <span class="gutter-fold">
            <IdeIcons v-if="row.isFold" name="chevron-down" :size="11" />
          </span>
          <span v-if="isIdea" class="gutter-icon-col">
            <IdeIcons
              v-if="row.gutterIcon"
              :name="gutterIconName(row.gutterIcon)"
              :size="13"
            />
          </span>
          <span
            class="gutter-diff"
            :class="row.diff ? (row.diff === 'add' ? 'is-add' : 'is-mod') : ''"
          />
          <div class="code-line-body">
            <template v-for="(seg, si) in row.segments" :key="si">
              <span v-if="seg.kind === 'hint'" class="inline-param-hint">{{ seg.text }}</span>
              <span v-else :class="seg.cls">{{ seg.text }}</span>
            </template>
            <span v-if="row.blameText" class="git-blame-hint">{{ row.blameText }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- VS Code 轻量代码缩略图 -->
    <aside v-if="!isIdea" class="vsc-minimap" aria-hidden="true">
      <div class="vsc-minimap-viewport" />
      <div class="vsc-minimap-lines">
        <div v-for="row in editorRows" :key="row.lineNo" class="mm-row">
          <span
            v-for="(bar, bi) in row.miniBars"
            :key="bi"
            class="mm-bar"
            :class="bar.cls"
            :style="{ width: `${bar.w}px` }"
          />
        </div>
      </div>
    </aside>

    <!-- IntelliJ IDEA 右侧滚动与检查标记轨 -->
    <aside v-else class="idea-marker-rail" aria-hidden="true">
      <span class="idea-status-dot" title="0 errors, 1 warning" />
      <div class="idea-rail-track">
        <span
          v-for="row in editorRows"
          v-show="row.diff || row.isActive"
          :key="row.lineNo"
          class="idea-rail-tick"
          :class="[
            row.diff === 'add' ? 'is-add' : row.diff === 'mod' ? 'is-mod' : 'is-active'
          ]"
          :style="{
            top: `${Math.min(96, ((row.lineNo - (activeFile.startLine ?? 1)) / Math.max(1, editorRows.length)) * 100)}%`
          }"
        />
      </div>
    </aside>
  </div>

  <!-- ==================== 设计模式（Figma / 即时设计） ==================== -->
  <div
    v-else
    class="design-stealth-canvas"
    :class="isJsDesign ? 'is-jsdesign' : 'is-figma'"
  >
    <div class="design-ruler-corner">{{ isJsDesign ? '像素' : 'px' }}</div>
    <div class="design-ruler-top" aria-hidden="true">
      <span
        v-for="tick in rulerTicks"
        :key="`tx-${tick}`"
        class="ruler-tick-h"
        :style="{ left: `${tick * 0.92 + 24}px` }"
      >
        {{ tick }}
      </span>
    </div>
    <div class="design-ruler-left" aria-hidden="true">
      <span
        v-for="tick in rulerTicks"
        :key="`ty-${tick}`"
        class="ruler-tick-v"
        :style="{ top: `${tick * 0.72 + 20}px` }"
      >
        {{ tick }}
      </span>
    </div>

    <div class="design-canvas-stage">
      <!-- ==================== Figma（英文 SaaS 与移动端稿） ==================== -->
      <div v-if="!isJsDesign" class="artboard-row">
        <!-- 移动端画板 -->
        <div
          class="artboard-wrap"
          :class="{ 'is-selected': selectedLayerId === 'ios-home' }"
          @click="selectLayer('ios-home')"
        >
          <div class="artboard-title">iOS / Checkout Home</div>
          <div class="artboard-card artboard-mobile">
            <span v-if="selectedLayerId === 'ios-home'" class="artboard-handle is-tl" />
            <span v-if="selectedLayerId === 'ios-home'" class="artboard-handle is-tr" />
            <span v-if="selectedLayerId === 'ios-home'" class="artboard-handle is-bl" />
            <span v-if="selectedLayerId === 'ios-home'" class="artboard-handle is-br" />

            <div class="mob-status">
              <span>9:41</span>
              <span class="mob-status-pill">5G · 100%</span>
            </div>
            <div class="mob-head">
              <div>
                <div class="mob-eyebrow">Merchant Wallet</div>
                <div class="mob-title">Settlements</div>
              </div>
              <div class="mob-avatar">AC</div>
            </div>
            <div class="mob-hero-card">
              <div class="mob-hero-label">Monthly Active Revenue</div>
              <div class="mob-hero-value">$184,920.00</div>
              <div class="mob-hero-meta">
                <span class="mob-pill-ok">+18.4% MoM</span>
                <span>Auto-payout On</span>
              </div>
            </div>
            <div class="mob-actions">
              <div class="mob-act-btn is-primary">Transfer</div>
              <div class="mob-act-btn">Export CSV</div>
            </div>
            <div class="mob-section-title">Recent Settlements</div>
            <div class="mob-list">
              <div class="mob-list-row">
                <span class="mob-dot is-blue" />
                <div class="mob-list-text">
                  <div class="mob-list-name">Batch #8421 · US East</div>
                  <div class="mob-list-sub">May 14 · Approved</div>
                </div>
                <span class="mob-list-amt">+$24,180</span>
              </div>
              <div class="mob-list-row">
                <span class="mob-dot is-green" />
                <div class="mob-list-text">
                  <div class="mob-list-name">Batch #8418 · EU West</div>
                  <div class="mob-list-sub">May 12 · Settled</div>
                </div>
                <span class="mob-list-amt">+$16,420</span>
              </div>
              <div class="mob-list-row">
                <span class="mob-dot is-amber" />
                <div class="mob-list-text">
                  <div class="mob-list-name">Batch #8414 · APAC</div>
                  <div class="mob-list-sub">May 10 · Draft</div>
                </div>
                <span class="mob-list-amt">$9,850</span>
              </div>
            </div>
            <div class="mob-tabbar">
              <span class="is-on">Home</span>
              <span>Ledger</span>
              <span>Cards</span>
              <span>Settings</span>
            </div>
          </div>
          <div class="artboard-dim-pill">375 × 812</div>
        </div>

        <!-- Web SaaS 画板 -->
        <div
          class="artboard-wrap"
          :class="{ 'is-selected': selectedLayerId === 'web-dashboard' }"
          @click="selectLayer('web-dashboard')"
        >
          <div class="artboard-title">Web SaaS / Analytics</div>
          <div class="artboard-card artboard-web">
            <span v-if="selectedLayerId === 'web-dashboard'" class="artboard-handle is-tl" />
            <span v-if="selectedLayerId === 'web-dashboard'" class="artboard-handle is-tr" />
            <span v-if="selectedLayerId === 'web-dashboard'" class="artboard-handle is-bl" />
            <span v-if="selectedLayerId === 'web-dashboard'" class="artboard-handle is-br" />

            <aside class="web-rail">
              <div class="web-brand">PulsePay</div>
              <div class="web-nav-item is-on">Overview</div>
              <div class="web-nav-item">Revenue</div>
              <div class="web-nav-item">Checkout Flow</div>
              <div class="web-nav-item">Customers</div>
              <div class="web-nav-item">API Keys</div>
            </aside>
            <div class="web-main">
              <div class="web-topbar">
                <div>
                  <div class="web-title">Revenue Overview</div>
                  <div class="web-sub">Design System v3.2 · Auto Layout</div>
                </div>
                <div class="web-top-btns">
                  <span class="web-chip">Last 30d</span>
                  <span class="web-chip is-cta">Share Report</span>
                </div>
              </div>
              <div class="web-kpi-grid">
                <div class="web-kpi-card">
                  <div class="web-kpi-lbl">Net MRR</div>
                  <div class="web-kpi-val">$412.8k</div>
                  <div class="web-kpi-up">+12.6%</div>
                </div>
                <div class="web-kpi-card">
                  <div class="web-kpi-lbl">Active Teams</div>
                  <div class="web-kpi-val">2,846</div>
                  <div class="web-kpi-up">+4.1%</div>
                </div>
                <div class="web-kpi-card">
                  <div class="web-kpi-lbl">Success Rate</div>
                  <div class="web-kpi-val">99.4%</div>
                  <div class="web-kpi-up">+0.3%</div>
                </div>
                <div class="web-kpi-card">
                  <div class="web-kpi-lbl">P95 Latency</div>
                  <div class="web-kpi-val">42 ms</div>
                  <div class="web-kpi-muted">Healthy</div>
                </div>
              </div>
              <div class="web-panel">
                <div class="web-panel-head">
                  <span>Monthly Active Revenue Trend</span>
                  <span class="web-legend">FY 2026</span>
                </div>
                <div class="web-bars">
                  <span
                    v-for="(bh, bi) in figmaBars"
                    :key="bi"
                    class="web-bar"
                    :class="{ 'is-peak': bi === 11 }"
                    :style="{ height: `${bh}%` }"
                  />
                </div>
              </div>
              <div class="web-table">
                <div class="web-tr is-head">
                  <span>Account</span>
                  <span>Plan</span>
                  <span>Status</span>
                  <span class="ta-r">Volume</span>
                </div>
                <div class="web-tr">
                  <span>Northwind Labs</span>
                  <span>Enterprise</span>
                  <span class="tag-green">Approved</span>
                  <span class="ta-r">$68,400</span>
                </div>
                <div class="web-tr">
                  <span>Horizon Retail</span>
                  <span>Growth</span>
                  <span class="tag-blue">Review</span>
                  <span class="ta-r">$24,950</span>
                </div>
              </div>
            </div>
          </div>
          <div class="artboard-dim-pill">1280 × 800</div>
        </div>

        <!-- 设计基础与令牌画板 -->
        <div
          class="artboard-wrap"
          :class="{ 'is-selected': selectedLayerId === 'tokens-palette' }"
          @click="selectLayer('tokens-palette')"
        >
          <div class="artboard-title">Foundations / Tokens</div>
          <div class="artboard-card artboard-tokens">
            <span v-if="selectedLayerId === 'tokens-palette'" class="artboard-handle is-tl" />
            <span v-if="selectedLayerId === 'tokens-palette'" class="artboard-handle is-tr" />
            <span v-if="selectedLayerId === 'tokens-palette'" class="artboard-handle is-bl" />
            <span v-if="selectedLayerId === 'tokens-palette'" class="artboard-handle is-br" />

            <div class="tok-title">Color &amp; Spacing Tokens</div>
            <div class="tok-sub">8 px base grid · WCAG AA verified</div>
            <div class="tok-swatches">
              <div class="tok-swatch">
                <span class="tok-chip" style="background: #0d99ff" />
                <div class="tok-name">Primary</div>
                <div class="tok-hex">#0D99FF</div>
              </div>
              <div class="tok-swatch">
                <span class="tok-chip" style="background: #14ae5c" />
                <div class="tok-name">Success</div>
                <div class="tok-hex">#14AE5C</div>
              </div>
              <div class="tok-swatch">
                <span class="tok-chip" style="background: #f59e0b" />
                <div class="tok-name">Warning</div>
                <div class="tok-hex">#F59E0B</div>
              </div>
              <div class="tok-swatch">
                <span class="tok-chip" style="background: #f24822" />
                <div class="tok-name">Danger</div>
                <div class="tok-hex">#F24822</div>
              </div>
              <div class="tok-swatch">
                <span class="tok-chip" style="background: #1e1e1e" />
                <div class="tok-name">Ink</div>
                <div class="tok-hex">#1E1E1E</div>
              </div>
            </div>
            <div class="tok-type-box">
              <div class="tok-t-h1">Heading / 20px Semibold</div>
              <div class="tok-t-body">Body / 13px Regular · Line height 1.5</div>
              <div class="tok-t-cap">Caption / 11px Medium · Tracking +0.2px</div>
            </div>
          </div>
          <div class="artboard-dim-pill">640 × 520</div>
        </div>
      </div>

      <!-- ==================== 即时设计（纯中文界面） ==================== -->
      <div v-else class="artboard-row">
        <!-- 移动端画板 -->
        <div
          class="artboard-wrap"
          :class="{ 'is-selected': selectedLayerId === 'cn-mobile-home' }"
          @click="selectLayer('cn-mobile-home')"
        >
          <div class="artboard-title">移动端 / 工作台首页</div>
          <div class="artboard-card artboard-mobile is-cn">
            <span v-if="selectedLayerId === 'cn-mobile-home'" class="artboard-handle is-tl" />
            <span v-if="selectedLayerId === 'cn-mobile-home'" class="artboard-handle is-tr" />
            <span v-if="selectedLayerId === 'cn-mobile-home'" class="artboard-handle is-bl" />
            <span v-if="selectedLayerId === 'cn-mobile-home'" class="artboard-handle is-br" />

            <div class="mob-status">
              <span>09:41</span>
              <span class="mob-status-pill">5G · 100%</span>
            </div>
            <div class="mob-head">
              <div>
                <div class="mob-eyebrow">今日运营日报</div>
                <div class="mob-title">工作台概览</div>
              </div>
              <div class="mob-avatar is-cn">李</div>
            </div>
            <div class="mob-hero-card is-cn">
              <div class="mob-hero-label">本月成交额</div>
              <div class="mob-hero-value">¥ 1,284,600</div>
              <div class="mob-hero-meta">
                <span class="mob-pill-ok">较上月 +18.4%</span>
                <span>已核销</span>
              </div>
            </div>
            <div class="mob-actions">
              <div class="mob-act-btn is-primary is-cn">发起结算</div>
              <div class="mob-act-btn">账单导出</div>
            </div>
            <div class="mob-section-title">待办审批</div>
            <div class="mob-list">
              <div class="mob-list-row">
                <span class="mob-dot is-blue" />
                <div class="mob-list-text">
                  <div class="mob-list-name">华东供应商入驻复核</div>
                  <div class="mob-list-sub">今天 10:24 · 待审批</div>
                </div>
                <span class="mob-list-amt is-cn-warn">待办</span>
              </div>
              <div class="mob-list-row">
                <span class="mob-dot is-green" />
                <div class="mob-list-text">
                  <div class="mob-list-name">五月分润阶梯调整</div>
                  <div class="mob-list-sub">昨天 17:10 · 已通过</div>
                </div>
                <span class="mob-list-amt is-cn-ok">完成</span>
              </div>
              <div class="mob-list-row">
                <span class="mob-dot is-amber" />
                <div class="mob-list-text">
                  <div class="mob-list-name">大额提现风控核验</div>
                  <div class="mob-list-sub">昨天 14:35 · 处理中</div>
                </div>
                <span class="mob-list-amt">复核</span>
              </div>
            </div>
            <div class="mob-tabbar">
              <span class="is-on is-cn">工作台</span>
              <span>报表</span>
              <span>消息</span>
              <span>我的</span>
            </div>
          </div>
          <div class="artboard-dim-pill">375 × 812</div>
        </div>

        <!-- 后台数据看板画板 -->
        <div
          class="artboard-wrap"
          :class="{ 'is-selected': selectedLayerId === 'cn-web-admin' }"
          @click="selectLayer('cn-web-admin')"
        >
          <div class="artboard-title">后台 / 运营数据看板</div>
          <div class="artboard-card artboard-web is-cn">
            <span v-if="selectedLayerId === 'cn-web-admin'" class="artboard-handle is-tl" />
            <span v-if="selectedLayerId === 'cn-web-admin'" class="artboard-handle is-tr" />
            <span v-if="selectedLayerId === 'cn-web-admin'" class="artboard-handle is-bl" />
            <span v-if="selectedLayerId === 'cn-web-admin'" class="artboard-handle is-br" />

            <aside class="web-rail is-cn">
              <div class="web-brand">数据中心</div>
              <div class="web-nav-item is-on is-cn">工作台概览</div>
              <div class="web-nav-item">交易订单</div>
              <div class="web-nav-item">结算对账</div>
              <div class="web-nav-item">供应商管理</div>
              <div class="web-nav-item">系统设置</div>
            </aside>
            <div class="web-main">
              <div class="web-topbar">
                <div>
                  <div class="web-title">工作台概览</div>
                  <div class="web-sub">运营报表中心 · 栅格间距 8 像素</div>
                </div>
                <div class="web-top-btns">
                  <span class="web-chip">近30日</span>
                  <span class="web-chip is-cta is-cn">导出报表</span>
                </div>
              </div>
              <div class="web-kpi-grid">
                <div class="web-kpi-card">
                  <div class="web-kpi-lbl">本月成交额</div>
                  <div class="web-kpi-val">¥ 842.6万</div>
                  <div class="web-kpi-up">+14.2%</div>
                </div>
                <div class="web-kpi-card">
                  <div class="web-kpi-lbl">有效商户数</div>
                  <div class="web-kpi-val">1,248</div>
                  <div class="web-kpi-up">+6.8%</div>
                </div>
                <div class="web-kpi-card">
                  <div class="web-kpi-lbl">待办审批</div>
                  <div class="web-kpi-val">12 笔</div>
                  <div class="web-kpi-muted">今日处理</div>
                </div>
                <div class="web-kpi-card">
                  <div class="web-kpi-lbl">接口耗时</div>
                  <div class="web-kpi-val">18 毫秒</div>
                  <div class="web-kpi-up">运行稳定</div>
                </div>
              </div>
              <div class="web-panel">
                <div class="web-panel-head">
                  <span>近30日趋势</span>
                  <span class="web-legend">成交额（万元）</span>
                </div>
                <svg class="cn-trend-svg" viewBox="0 0 370 104" fill="none">
                  <line x1="14" y1="22" x2="356" y2="22" stroke="#EEF1F6" stroke-width="1" />
                  <line x1="14" y1="54" x2="356" y2="54" stroke="#EEF1F6" stroke-width="1" />
                  <line x1="14" y1="86" x2="356" y2="86" stroke="#EEF1F6" stroke-width="1" />
                  <path :d="cnAreaPath" fill="#3370FF" fill-opacity="0.12" />
                  <path :d="cnLinePath" stroke="#3370FF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
                  <circle cx="280" cy="24" r="3.5" fill="#FFFFFF" stroke="#3370FF" stroke-width="2" />
                  <circle cx="356" cy="14" r="3.5" fill="#3370FF" />
                </svg>
                <div class="cn-axis-row">
                  <span>1日</span>
                  <span>10日</span>
                  <span>20日</span>
                  <span>30日</span>
                </div>
              </div>
              <div class="web-table">
                <div class="web-tr is-head">
                  <span>商户名称</span>
                  <span>事项类型</span>
                  <span>审批状态</span>
                  <span class="ta-r">涉及金额</span>
                </div>
                <div class="web-tr">
                  <span>星河供应链</span>
                  <span>费率变更</span>
                  <span class="tag-blue">待审批</span>
                  <span class="ta-r">¥ 68,400</span>
                </div>
                <div class="web-tr">
                  <span>北辰商贸</span>
                  <span>提现复核</span>
                  <span class="tag-green">已通过</span>
                  <span class="ta-r">¥ 24,950</span>
                </div>
              </div>
            </div>
          </div>
          <div class="artboard-dim-pill">1280 × 800</div>
        </div>

        <!-- 品牌色板与组件规范画板 -->
        <div
          class="artboard-wrap"
          :class="{ 'is-selected': selectedLayerId === 'cn-tokens' }"
          @click="selectLayer('cn-tokens')"
        >
          <div class="artboard-title">规范 / 品牌色板与组件规范</div>
          <div class="artboard-card artboard-tokens is-cn">
            <span v-if="selectedLayerId === 'cn-tokens'" class="artboard-handle is-tl" />
            <span v-if="selectedLayerId === 'cn-tokens'" class="artboard-handle is-tr" />
            <span v-if="selectedLayerId === 'cn-tokens'" class="artboard-handle is-bl" />
            <span v-if="selectedLayerId === 'cn-tokens'" class="artboard-handle is-br" />

            <div class="tok-title">品牌色板与组件规范</div>
            <div class="tok-sub">主色 / 成功 / 警示 / 危险 / 正文 · 色值单位 十六进制</div>
            <div class="tok-swatches">
              <div class="tok-swatch">
                <span class="tok-chip" style="background: #3370ff" />
                <div class="tok-name">主色</div>
                <div class="tok-hex">#3370FF</div>
              </div>
              <div class="tok-swatch">
                <span class="tok-chip" style="background: #00b42a" />
                <div class="tok-name">成功</div>
                <div class="tok-hex">#00B42A</div>
              </div>
              <div class="tok-swatch">
                <span class="tok-chip" style="background: #ff7d00" />
                <div class="tok-name">警示</div>
                <div class="tok-hex">#FF7D00</div>
              </div>
              <div class="tok-swatch">
                <span class="tok-chip" style="background: #f53f3f" />
                <div class="tok-name">危险</div>
                <div class="tok-hex">#F53F3F</div>
              </div>
              <div class="tok-swatch">
                <span class="tok-chip" style="background: #1d2129" />
                <div class="tok-name">正文</div>
                <div class="tok-hex">#1D2129</div>
              </div>
            </div>
            <div class="tok-type-box">
              <div class="tok-t-h1">页面标题 · 20 像素 加粗</div>
              <div class="tok-t-body">正文字号 · 13 像素 常规 · 行高 1.5</div>
              <div class="tok-t-cap">辅助说明 · 11 像素 次要 · 间距 8 像素</div>
            </div>
            <div class="tok-btn-row">
              <span class="tok-btn-demo is-primary">主要按钮</span>
              <span class="tok-btn-demo">次要按钮</span>
              <span class="tok-btn-meta">已对齐基准栅格 8 像素</span>
            </div>
          </div>
          <div class="artboard-dim-pill">640 × 520</div>
        </div>
      </div>
    </div>

    <div class="canvas-float-pill">
      <IdeIcons name="minus" :size="12" />
      <span>100%</span>
      <IdeIcons name="plus" :size="12" />
      <span class="float-sep" />
      <span>{{ isJsDesign ? '画布帮助' : 'Help' }}</span>
    </div>
  </div>
</template>

<style scoped>
/* ==================== 代码编辑器 ==================== */
.stealth-code-editor {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
  font-family: 'JetBrains Mono', 'Cascadia Code', Consolas, monospace;
  font-size: 13px;
  line-height: 1.62;
  user-select: text;
}

.stealth-code-editor.is-idea {
  background: #1e1f22;
  color: #bcbec4;
  --sh-kw: #cf8e6d;
  --sh-ctrl: #cf8e6d;
  --sh-ann: #b3ae60;
  --sh-str: #6aab73;
  --sh-num: #2aacb8;
  --sh-cm: #7a7e85;
  --sh-type: #bcbec4;
  --sh-fn: #56a8f5;
  --sh-field: #c77dbb;
  --sh-prop: #c77dbb;
  --sh-punct: #bcbec4;
  --editor-gutter-bg: #1e1f22;
  --editor-active-bg: #26282e;
  --editor-lineno: #4e5157;
  --editor-lineno-active: #a1a3ab;
  --editor-hint-bg: #2b2d30;
  --editor-hint-border: #3c3f44;
  --editor-hint-fg: #8c9099;
}

.stealth-code-editor.is-vscode {
  background: #1e1e1e;
  color: #d4d4d4;
  --sh-kw: #569cd6;
  --sh-ctrl: #c586c0;
  --sh-ann: #dcdcaa;
  --sh-str: #ce9178;
  --sh-num: #b5cea8;
  --sh-cm: #6a9955;
  --sh-type: #4ec9b0;
  --sh-fn: #dcdcaa;
  --sh-field: #9cdcfe;
  --sh-prop: #9cdcfe;
  --sh-punct: #d4d4d4;
  --editor-gutter-bg: #1e1e1e;
  --editor-active-bg: #2a2d2e;
  --editor-lineno: #858585;
  --editor-lineno-active: #c6c6c6;
  --editor-hint-bg: #252526;
  --editor-hint-border: #3d3d3d;
  --editor-hint-fg: #8b949e;
}

.code-scroll-pane {
  flex: 1;
  min-width: 0;
  overflow: auto;
  padding: 10px 0 24px;
}

.code-lines {
  display: table;
  min-width: 100%;
}

.code-row {
  display: flex;
  align-items: center;
  min-height: 21px;
  padding-right: 28px;
}

.code-row.is-active {
  background: var(--editor-active-bg);
}

.gutter-lineno {
  flex: 0 0 46px;
  text-align: right;
  padding-right: 8px;
  font-size: 12px;
  color: var(--editor-lineno);
  user-select: none;
}

.code-row.is-active .gutter-lineno {
  color: var(--editor-lineno-active);
}

.gutter-fold {
  flex: 0 0 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #6b7078;
  user-select: none;
}

.gutter-icon-col {
  flex: 0 0 18px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  user-select: none;
}

.gutter-diff {
  flex: 0 0 3px;
  align-self: stretch;
  margin-right: 12px;
  background: transparent;
}

.gutter-diff.is-add {
  background: #549159;
}

.gutter-diff.is-mod {
  background: #375fad;
}

.code-line-body {
  white-space: pre;
  min-width: 0;
}

.sh-kw { color: var(--sh-kw); }
.sh-ctrl { color: var(--sh-ctrl); }
.sh-ann { color: var(--sh-ann); }
.sh-str { color: var(--sh-str); }
.sh-num { color: var(--sh-num); }
.sh-cm { color: var(--sh-cm); font-style: italic; }
.sh-type { color: var(--sh-type); }
.sh-fn { color: var(--sh-fn); }
.sh-field { color: var(--sh-field); }
.sh-prop { color: var(--sh-prop); }
.sh-punct { color: var(--sh-punct); }

.inline-param-hint {
  display: inline-block;
  margin: 0 3px 0 1px;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 11px;
  line-height: 1.45;
  color: var(--editor-hint-fg);
  background: var(--editor-hint-bg);
  border: 1px solid var(--editor-hint-border);
  vertical-align: baseline;
  user-select: none;
}

.git-blame-hint {
  margin-left: 24px;
  font-size: 11.5px;
  color: #5c616a;
  font-style: normal;
  user-select: none;
}

/* VS Code 代码缩略图 */
.vsc-minimap {
  position: relative;
  flex: 0 0 88px;
  background: rgba(30, 30, 30, 0.92);
  border-left: 1px solid rgba(255, 255, 255, 0.04);
  overflow: hidden;
  padding: 8px 6px;
  user-select: none;
}

.vsc-minimap-viewport {
  position: absolute;
  left: 0;
  right: 0;
  top: 22px;
  height: 92px;
  background: rgba(121, 121, 121, 0.16);
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  border-bottom: 1px solid rgba(255, 255, 255, 0.06);
  pointer-events: none;
}

.vsc-minimap-lines {
  display: flex;
  flex-direction: column;
  gap: 2.5px;
  opacity: 0.72;
}

.mm-row {
  display: flex;
  align-items: center;
  height: 2.5px;
  gap: 1px;
  overflow: hidden;
}

.mm-bar {
  display: inline-block;
  height: 2px;
  border-radius: 1px;
  flex-shrink: 0;
}

.mm-space { background: transparent; }
.mm-plain { background: #8f939b; }
.mm-sh-kw { background: #569cd6; }
.mm-sh-ctrl { background: #c586c0; }
.mm-sh-str { background: #ce9178; }
.mm-sh-num { background: #b5cea8; }
.mm-sh-cm { background: #6a9955; }
.mm-sh-type { background: #4ec9b0; }
.mm-sh-fn { background: #dcdcaa; }
.mm-sh-prop { background: #9cdcfe; }
.mm-sh-field { background: #9cdcfe; }
.mm-sh-ann { background: #dcdcaa; }
.mm-sh-punct { background: #6c7078; }

/* IDEA 右侧检查标记轨 */
.idea-marker-rail {
  flex: 0 0 14px;
  background: #1e1f22;
  border-left: 1px solid #2c2e33;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-top: 6px;
}

.idea-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  background: #e0b354;
  margin-bottom: 6px;
}

.idea-rail-track {
  position: relative;
  flex: 1;
  width: 100%;
}

.idea-rail-tick {
  position: absolute;
  left: 3px;
  right: 3px;
  height: 3px;
  border-radius: 1px;
}

.idea-rail-tick.is-add { background: #549159; }
.idea-rail-tick.is-mod { background: #4e80e8; }
.idea-rail-tick.is-active { background: #5a5d66; height: 2px; }

/* ==================== 设计画布 ==================== */
.design-stealth-canvas {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: grid;
  grid-template-columns: 20px 1fr;
  grid-template-rows: 20px 1fr;
  font-family: 'Inter', 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', sans-serif;
}

.design-stealth-canvas.is-figma {
  --sel-accent: #0d99ff;
  --canvas-bg: #e5e5e5;
  --ruler-bg: #f5f5f5;
  --ruler-border: #d9d9d9;
  --ruler-fg: #757575;
  background: var(--canvas-bg);
}

.design-stealth-canvas.is-jsdesign {
  --sel-accent: #3370ff;
  --canvas-bg: #f0f2f5;
  --ruler-bg: #fafafa;
  --ruler-border: #e5e6eb;
  --ruler-fg: #86909c;
  background: var(--canvas-bg);
}

.design-ruler-corner {
  grid-column: 1;
  grid-row: 1;
  background: var(--ruler-bg);
  border-right: 1px solid var(--ruler-border);
  border-bottom: 1px solid var(--ruler-border);
  font-size: 8.5px;
  color: var(--ruler-fg);
  display: flex;
  align-items: center;
  justify-content: center;
  user-select: none;
}

.design-ruler-top {
  position: relative;
  grid-column: 2;
  grid-row: 1;
  background-color: var(--ruler-bg);
  background-image: repeating-linear-gradient(
    to right,
    rgba(0, 0, 0, 0.14) 0 1px,
    transparent 1px 20px
  );
  background-size: 100% 5px;
  background-position: bottom left;
  background-repeat: no-repeat;
  border-bottom: 1px solid var(--ruler-border);
  overflow: hidden;
  user-select: none;
}

.design-ruler-left {
  position: relative;
  grid-column: 1;
  grid-row: 2;
  background-color: var(--ruler-bg);
  background-image: repeating-linear-gradient(
    to bottom,
    rgba(0, 0, 0, 0.14) 0 1px,
    transparent 1px 20px
  );
  background-size: 5px 100%;
  background-position: top right;
  background-repeat: no-repeat;
  border-right: 1px solid var(--ruler-border);
  overflow: hidden;
  user-select: none;
}

.ruler-tick-h {
  position: absolute;
  top: 2px;
  font-size: 9px;
  color: var(--ruler-fg);
  line-height: 1;
}

.ruler-tick-v {
  position: absolute;
  left: 3px;
  font-size: 8.5px;
  color: var(--ruler-fg);
  writing-mode: vertical-rl;
  transform: rotate(180deg);
  line-height: 1;
}

.design-canvas-stage {
  grid-column: 2;
  grid-row: 2;
  overflow: auto;
  padding: 36px 40px 64px;
  background-color: var(--canvas-bg);
  background-image: radial-gradient(rgba(0, 0, 0, 0.11) 1px, transparent 1px);
  background-size: 16px 16px;
}

.artboard-row {
  display: flex;
  align-items: flex-start;
  gap: 36px;
  min-width: max-content;
}

.artboard-wrap {
  position: relative;
  cursor: pointer;
}

.artboard-title {
  font-size: 11px;
  font-weight: 500;
  color: #6b7280;
  margin-bottom: 6px;
}

.artboard-wrap.is-selected .artboard-title {
  color: var(--sel-accent);
  font-weight: 600;
}

.artboard-card {
  position: relative;
  background: #ffffff;
  border: 1px solid #d5d9e0;
  border-radius: 6px;
  box-shadow: 0 8px 24px rgba(15, 23, 42, 0.08);
  color: #1d2129;
  transition: border-color 0.12s ease;
}

.artboard-wrap.is-selected .artboard-card {
  border: 1.5px solid var(--sel-accent);
  box-shadow: 0 10px 28px rgba(13, 153, 255, 0.14);
}

.artboard-handle {
  position: absolute;
  width: 7px;
  height: 7px;
  background: #ffffff;
  border: 1.5px solid var(--sel-accent);
  z-index: 4;
}

.artboard-handle.is-tl { top: -4px; left: -4px; }
.artboard-handle.is-tr { top: -4px; right: -4px; }
.artboard-handle.is-bl { bottom: -4px; left: -4px; }
.artboard-handle.is-br { bottom: -4px; right: -4px; }

.artboard-dim-pill {
  display: inline-flex;
  margin: 8px auto 0;
  padding: 2px 7px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 600;
  color: #ffffff;
  background: #6b7280;
  position: relative;
  left: 50%;
  transform: translateX(-50%);
}

.artboard-wrap.is-selected .artboard-dim-pill {
  background: var(--sel-accent);
}

/* 移动端画板样式 */
.artboard-mobile {
  width: 258px;
  padding: 12px 14px 10px;
  background: #f7f8fa;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.mob-status {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  font-weight: 600;
  color: #1f2937;
}

.mob-status-pill {
  color: #6b7280;
  font-weight: 500;
}

.mob-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.mob-eyebrow {
  font-size: 10px;
  color: #6b7280;
}

.mob-title {
  font-size: 15px;
  font-weight: 700;
  color: #111827;
}

.mob-avatar {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: #0d99ff;
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.mob-avatar.is-cn {
  background: #3370ff;
}

.mob-hero-card {
  background: linear-gradient(135deg, #0d99ff, #1f6feb);
  color: #ffffff;
  border-radius: 10px;
  padding: 12px;
}

.mob-hero-card.is-cn {
  background: linear-gradient(135deg, #3370ff, #2254d9);
}

.mob-hero-label {
  font-size: 10.5px;
  opacity: 0.88;
}

.mob-hero-value {
  font-size: 19px;
  font-weight: 700;
  margin: 4px 0 8px;
  letter-spacing: -0.3px;
}

.mob-hero-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 10px;
}

.mob-pill-ok {
  padding: 2px 6px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.22);
  font-weight: 600;
}

.mob-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.mob-act-btn {
  text-align: center;
  padding: 7px 6px;
  border-radius: 7px;
  font-size: 11px;
  font-weight: 600;
  background: #ffffff;
  color: #374151;
  border: 1px solid #e5e7eb;
}

.mob-act-btn.is-primary {
  background: #0d99ff;
  border-color: #0d99ff;
  color: #ffffff;
}

.mob-act-btn.is-primary.is-cn {
  background: #3370ff;
  border-color: #3370ff;
}

.mob-section-title {
  font-size: 11px;
  font-weight: 700;
  color: #374151;
  margin-top: 2px;
}

.mob-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mob-list-row {
  display: flex;
  align-items: center;
  gap: 8px;
  background: #ffffff;
  border: 1px solid #ebedf0;
  border-radius: 8px;
  padding: 7px 9px;
}

.mob-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.mob-dot.is-blue { background: #3370ff; }
.mob-dot.is-green { background: #14ae5c; }
.mob-dot.is-amber { background: #f59e0b; }

.mob-list-text {
  flex: 1;
  min-width: 0;
}

.mob-list-name {
  font-size: 10.5px;
  font-weight: 600;
  color: #1f2937;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.mob-list-sub {
  font-size: 9.5px;
  color: #86909c;
}

.mob-list-amt {
  font-size: 10.5px;
  font-weight: 700;
  color: #111827;
}

.mob-list-amt.is-cn-warn { color: #d97706; }
.mob-list-amt.is-cn-ok { color: #059669; }

.mob-tabbar {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  text-align: center;
  border-top: 1px solid #e5e7eb;
  padding-top: 7px;
  margin-top: 2px;
  font-size: 10px;
  color: #86909c;
}

.mob-tabbar .is-on {
  color: #0d99ff;
  font-weight: 700;
}

.mob-tabbar .is-on.is-cn {
  color: #3370ff;
}

/* Web SaaS / 后台看板画板样式 */
.artboard-web {
  width: 540px;
  min-height: 416px;
  display: grid;
  grid-template-columns: 112px 1fr;
  overflow: hidden;
}

.web-rail {
  background: #f8fafc;
  border-right: 1px solid #e5e7eb;
  padding: 12px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.web-brand {
  font-size: 12px;
  font-weight: 800;
  color: #111827;
  padding: 4px 8px 10px;
}

.web-nav-item {
  font-size: 10.5px;
  color: #4b5563;
  padding: 6px 8px;
  border-radius: 5px;
}

.web-nav-item.is-on {
  background: #e5f3ff;
  color: #0d99ff;
  font-weight: 600;
}

.web-nav-item.is-on.is-cn {
  background: #eaf1ff;
  color: #3370ff;
}

.web-main {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  background: #ffffff;
}

.web-topbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.web-title {
  font-size: 13.5px;
  font-weight: 700;
  color: #111827;
}

.web-sub {
  font-size: 10px;
  color: #86909c;
}

.web-top-btns {
  display: flex;
  gap: 6px;
}

.web-chip {
  font-size: 10px;
  padding: 4px 8px;
  border-radius: 5px;
  border: 1px solid #e5e7eb;
  color: #374151;
}

.web-chip.is-cta {
  background: #0d99ff;
  border-color: #0d99ff;
  color: #ffffff;
  font-weight: 600;
}

.web-chip.is-cta.is-cn {
  background: #3370ff;
  border-color: #3370ff;
}

.web-kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}

.web-kpi-card {
  border: 1px solid #ebedf0;
  border-radius: 6px;
  padding: 8px;
  background: #fafbfc;
}

.web-kpi-lbl {
  font-size: 9.5px;
  color: #6b7280;
}

.web-kpi-val {
  font-size: 13px;
  font-weight: 700;
  color: #111827;
  margin: 3px 0 2px;
}

.web-kpi-up {
  font-size: 9.5px;
  color: #059669;
  font-weight: 600;
}

.web-kpi-muted {
  font-size: 9.5px;
  color: #86909c;
}

.web-panel {
  border: 1px solid #ebedf0;
  border-radius: 6px;
  padding: 10px 12px;
}

.web-panel-head {
  display: flex;
  justify-content: space-between;
  font-size: 10.5px;
  font-weight: 600;
  color: #374151;
  margin-bottom: 8px;
}

.web-legend {
  font-size: 9.5px;
  font-weight: 500;
  color: #86909c;
}

.web-bars {
  height: 92px;
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding-top: 6px;
  border-bottom: 1px solid #f1f5f9;
}

.web-bar {
  flex: 1;
  border-radius: 3px 3px 0 0;
  background: #b8e0ff;
}

.web-bar.is-peak {
  background: #0d99ff;
}

.cn-trend-svg {
  width: 100%;
  height: 92px;
  display: block;
}

.cn-axis-row {
  display: flex;
  justify-content: space-between;
  font-size: 9.5px;
  color: #86909c;
  margin-top: 2px;
}

.web-table {
  border: 1px solid #ebedf0;
  border-radius: 6px;
  overflow: hidden;
  font-size: 10px;
}

.web-tr {
  display: grid;
  grid-template-columns: 1.5fr 1fr 0.9fr 0.9fr;
  align-items: center;
  padding: 6px 10px;
  border-top: 1px solid #f2f3f5;
  color: #374151;
}

.web-tr.is-head {
  border-top: none;
  background: #f8fafc;
  font-weight: 600;
  color: #6b7280;
}

.ta-r {
  text-align: right;
}

.tag-green {
  color: #059669;
  font-weight: 600;
}

.tag-blue {
  color: #2563eb;
  font-weight: 600;
}

/* 令牌规范画板样式 */
.artboard-tokens {
  width: 300px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.tok-title {
  font-size: 13.5px;
  font-weight: 700;
  color: #111827;
}

.tok-sub {
  font-size: 10px;
  color: #86909c;
  margin-top: -8px;
}

.tok-swatches {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 8px;
}

.tok-swatch {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.tok-chip {
  height: 36px;
  border-radius: 6px;
  border: 1px solid rgba(0, 0, 0, 0.08);
}

.tok-name {
  font-size: 9.5px;
  font-weight: 600;
  color: #374151;
}

.tok-hex {
  font-size: 8.5px;
  color: #86909c;
}

.tok-type-box {
  background: #f8fafc;
  border: 1px solid #ebedf0;
  border-radius: 6px;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.tok-t-h1 { font-size: 13.5px; font-weight: 700; color: #111827; }
.tok-t-body { font-size: 11px; color: #374151; }
.tok-t-cap { font-size: 10px; color: #86909c; }

.tok-btn-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.tok-btn-demo {
  font-size: 10px;
  padding: 4px 10px;
  border-radius: 5px;
  border: 1px solid #d1d5db;
  color: #374151;
  background: #ffffff;
}

.tok-btn-demo.is-primary {
  background: #3370ff;
  border-color: #3370ff;
  color: #ffffff;
  font-weight: 600;
}

.tok-btn-meta {
  margin-left: auto;
  font-size: 9.5px;
  color: #86909c;
}

/* 右下角悬浮缩放与帮助胶囊 */
.canvas-float-pill {
  position: absolute;
  right: 14px;
  bottom: 14px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-radius: 99px;
  font-size: 11px;
  font-weight: 500;
  color: #374151;
  background: rgba(255, 255, 255, 0.94);
  border: 1px solid #d5d9e0;
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.1);
  user-select: none;
  z-index: 6;
}

.float-sep {
  width: 1px;
  height: 12px;
  background: #e5e7eb;
}
</style>
