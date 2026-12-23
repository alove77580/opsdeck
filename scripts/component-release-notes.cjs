// 作者：Lethe；创建日期：2026-12-21。
// 服务端、飞牛 fpk、中继节点更新日志生成器：严格按对应模块路径的真实 Git 提交生成，避免模板化重复与跨端凑数。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { compareVersion } = require('./update-security.cjs');
const { classify, gitReader } = require('./desktop-release-notes.cjs');

const CATEGORIES = [
  ['breaking', '破坏性变更'],
  ['upgrade', '升级提示'],
  ['feature', '新功能'],
  ['performance', '性能'],
  ['fix', '修复'],
];

const SERVER_PATHSPECS = [
  'cmd/autoship',
  'internal',
  'frontend',
  'go.mod',
  'go.sum',
  'deploy/Dockerfile',
  'deploy/entrypoint.sh',
  'scripts/server-release.cjs',
  ':!internal/app/changelog/server-releases.json',
  ':!internal/app/changelog/relay-releases.json',
  ':!deploy/fnos',
  ':!internal/relay',
  ':!cmd/opsdeck-relay',
  ':!scripts/build-fnos-fpk.cjs',
  ':!scripts/install-relay.sh',
];

const FNOS_PATHSPECS = [
  'deploy/fnos',
  'scripts/build-fnos-fpk.cjs',
];

const RELAY_PATHSPECS = [
  'cmd/opsdeck-relay',
  'internal/relay',
  'scripts/install-relay.sh',
  '.github/workflows/relay-release.yml',
];

function escapeMarkdown(text) {
  return String(text || '')
    .replace(/\r?\n/g, ' ')
    .replace(/[\\`*_{}\[\]()<>#+!|]/g, '\\$&');
}

function isNoiseSubject(subject, category) {
  if (!subject || /^Merge\b/i.test(subject)) return true;
  if (category === 'breaking') return false;
  return /^(?:docs|test|tests|ci|build|chore)(?:\([^)]*\))?!?:/i.test(subject)
    || /^(?:发布|同步版本|更新版本|版本号)|^(?:update|bump|release)(?:\s|$)|^(?:wip|test|更新|调整|修复|同步|小改动|无意义提交)$/i.test(subject);
}

function collectGitItems(git, range, pathspecs, limit = 24) {
  const args = ['log', '--no-merges', '-n', '120', '--format=%H%x1f%s%x1f%b%x1e', range, '--', ...pathspecs];
  const raw = git(args);
  if (!raw) return [];
  const seen = new Set();
  const items = [];
  for (const entry of raw.split('\x1e')) {
    const [hash = '', rawSubject = '', body = ''] = entry.trim().split('\x1f');
    const subject = rawSubject.trim();
    const category = classify(subject, body);
    if (isNoiseSubject(subject, category)) continue;
    const title = subject.replace(/^[a-z]+(?:\([^)]*\))?!?:\s*/i, '').trim().slice(0, 200);
    if (!title || seen.has(title)) continue;
    seen.add(title);
    const shortHash = hash.trim().slice(0, 7);
    items.push({
      category,
      title,
      description: shortHash ? `提交 ${shortHash}` : title,
    });
    if (items.length >= limit) break;
  }
  return items;
}

function previousTag(git, prefix, currentVersion, currentTag) {
  const pattern = new RegExp(`^${prefix}(\\d+\\.\\d+\\.\\d+)(?:-beta(?:[.-]\\d+)?)?$`);
  const tags = git(['tag', '--merged', 'HEAD', '--list', `${prefix}*`])
    .split(/\r?\n/)
    .map(tag => ({ tag: tag.trim(), version: tag.trim().match(pattern)?.[1] }))
    .filter(item => item.version && item.tag !== currentTag && compareVersion(item.version, currentVersion) <= 0)
    .sort((a, b) => compareVersion(b.version, a.version));
  return tags[0]?.tag || '';
}

function renderCategorizedItems(items) {
  const lines = [];
  for (const [key, label] of CATEGORIES) {
    const group = items.filter(item => item.category === key);
    if (!group.length) continue;
    lines.push(`### ${label}`, '');
    for (const item of group) {
      const desc = item.description && item.description !== item.title ? `：${escapeMarkdown(item.description)}` : '';
      lines.push(`- **${escapeMarkdown(item.title)}**${desc}`);
    }
    lines.push('');
  }
  return lines;
}

function loadCuratedServerRelease(root, version) {
  const file = path.join(root, 'internal/app/changelog/server-releases.json');
  if (!fs.existsSync(file)) return null;
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(list)) return null;
    const matched = list.find(item => item && item.version === version);
    if (!matched || !Array.isArray(matched.items) || !matched.items.length) return null;
    return matched;
  } catch {
    return null;
  }
}

function loadCuratedRelayRelease(root, { date, head } = {}) {
  const file = path.join(root, 'internal/app/changelog/relay-releases.json');
  if (!fs.existsSync(file)) return null;
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(list)) return null;
    const matched = list.find(item => item && Array.isArray(item.items) && item.items.length
      && ((head && item.commit && head.startsWith(item.commit)) || (date && item.date === date)));
    return matched || null;
  } catch {
    return null;
  }
}

function upsertServerRelease(root, release) {
  if (!release || !/^\d+\.\d+\.\d+$/.test(release.version) || !/^\d{4}-\d{2}-\d{2}$/.test(release.date)
    || !Array.isArray(release.items) || !release.items.length) {
    throw new Error('服务端结构化更新说明格式无效');
  }
  const file = path.join(root, 'internal/app/changelog/server-releases.json');
  let history = [];
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(parsed)) throw new Error('服务端更新说明必须为数组');
    history = parsed.filter(item => item && item.version !== release.version);
  }
  history.push(release);
  history.sort((a, b) => compareVersion(b.version, a.version));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(history, null, 2) + '\n', 'utf8');
  return file;
}

function buildServerReleaseContent({
  root,
  version,
  channel = 'stable',
  publishedAt = new Date().toISOString(),
  hasFnos = false,
  git = gitReader(root),
}) {
  const date = publishedAt.slice(0, 10);
  const currentTag = `server-v${version}${channel === 'beta' && !version.includes('-') ? '-beta' : ''}`;
  const curated = loadCuratedServerRelease(root, version);
  const hasCuratedFnos = Boolean(curated && Array.isArray(curated.fnosItems) && curated.fnosItems.length);
  const needsGit = !curated || (hasFnos && !hasCuratedFnos);
  const baseTag = needsGit ? previousTag(git, 'server-v', version, currentTag) : '';
  const range = baseTag ? `${baseTag}..HEAD` : 'HEAD';

  const serverItems = curated
    ? curated.items
    : collectGitItems(git, range, SERVER_PATHSPECS);
  const fnosItems = hasFnos
    ? (hasCuratedFnos
        ? curated.fnosItems
        : collectGitItems(git, range, FNOS_PATHSPECS, 16))
    : [];

  const lines = [`## v${version} · ${date}`, ''];
  if (curated && Array.isArray(curated.summary) && curated.summary.length) {
    lines.push(...curated.summary.map(escapeMarkdown), '');
  } else if (baseTag) {
    lines.push(`对比 ${baseTag} 的服务端真实改动汇总：`, '');
  } else {
    lines.push('服务端真实改动汇总：', '');
  }

  if (serverItems.length) {
    lines.push(...renderCategorizedItems(serverItems));
  } else {
    lines.push('### 升级提示', '', `- **服务端镜像同步构建**：本次相对 ${baseTag || '上一版本'} 未检测到服务端源码提交，仅执行构建与发布校验。`, '');
  }

  if (hasFnos) {
    lines.push('### 飞牛 fnOS (.fpk)', '');
    if (fnosItems.length) {
      for (const item of fnosItems) {
        const label = CATEGORIES.find(([k]) => k === item.category)?.[1] || '升级提示';
        const desc = item.description && item.description !== item.title ? `：${escapeMarkdown(item.description)}` : '';
        lines.push(`- **${label} · ${escapeMarkdown(item.title)}**${desc}`);
      }
    } else {
      lines.push(`- **同步打包服务端 v${version}**：飞牛打包脚本与配置本次无独立变更，随服务端版本生成 x86 / arm 原生 .fpk 安装包。`);
    }
    lines.push('');
  }

  const plainParts = [];
  if (serverItems.length) {
    plainParts.push(...serverItems.map(item => `${CATEGORIES.find(([k]) => k === item.category)?.[1] || '升级提示'}：${item.title}`));
  } else {
    plainParts.push(`服务端 v${version} 同步构建发布。`);
  }
  if (hasFnos) {
    plainParts.push(
      fnosItems.length
        ? `飞牛 fpk：${fnosItems.map(item => item.title).join('；')}`
        : `飞牛 fpk：同步内置服务端 v${version}，打包脚本与配置无独立变更。`
    );
  }

  return {
    version,
    date,
    baseTag,
    serverItems,
    fnosItems,
    releaseNotes: plainParts.join('\n').slice(0, 12000),
    releaseBody: lines.join('\n').trim() + '\n',
  };
}

function buildRelayReleaseContent({
  root,
  publishedAt = new Date().toISOString(),
  since = '',
  git = gitReader(root),
}) {
  const date = publishedAt.slice(0, 10);
  const head = git(['rev-parse', '--short=7', 'HEAD']) || 'unknown';
  let range = 'HEAD';
  if (since && /^[a-f0-9]{7,40}$/i.test(since)) {
    range = `${since}..HEAD`;
  }
  const curated = loadCuratedRelayRelease(root, { date, head });
  let items = curated ? curated.items : collectGitItems(git, range, RELAY_PATHSPECS, 20);
  if (!curated && !items.length && range !== 'HEAD') {
    items = collectGitItems(git, 'HEAD', RELAY_PATHSPECS, 8);
  }

  const lines = [`## relay-${date} · ${head}`, ''];
  if (curated && Array.isArray(curated.summary) && curated.summary.length) {
    lines.push(...curated.summary.map(escapeMarkdown), '');
  } else {
    lines.push(`云舵端到端 TLS 透传中继节点（Linux amd64 / arm64），构建日期 ${date}。`, '');
  }
  if (items.length) {
    lines.push(...renderCategorizedItems(items));
  } else {
    lines.push('### 升级提示', '', `- **中继二进制重编译（${head}）**：本次未检测到中继目录独立功能提交，仅更新预编译产物与 SHA256 校验文件。`, '');
  }
  return {
    date,
    head,
    items,
    releaseBody: lines.join('\n').trim() + '\n',
  };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (prefix, fallback = '') => {
    const found = args.find(arg => arg.startsWith(prefix));
    return found ? found.slice(prefix.length) : fallback;
  };
  const kind = getArg('--kind=');
  const out = getArg('--out=');
  const root = path.resolve(__dirname, '..');
  let body = '';
  if (kind === 'relay') {
    body = buildRelayReleaseContent({ root, since: getArg('--since=') }).releaseBody;
  } else if (kind === 'server') {
    body = buildServerReleaseContent({
      root,
      version: getArg('--version='),
      channel: getArg('--channel=', 'stable'),
      hasFnos: args.includes('--has-fnos'),
    }).releaseBody;
  } else {
    throw new Error('用法：node scripts/component-release-notes.cjs --kind=relay|server [--version=x.y.z] [--has-fnos] [--out=file]');
  }
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, body, 'utf8');
  } else {
    process.stdout.write(body);
  }
}

module.exports = {
  CATEGORIES,
  isNoiseSubject,
  loadCuratedServerRelease,
  loadCuratedRelayRelease,
  upsertServerRelease,
  buildServerReleaseContent,
  buildRelayReleaseContent,
  collectGitItems,
  SERVER_PATHSPECS,
  FNOS_PATHSPECS,
  RELAY_PATHSPECS,
};
