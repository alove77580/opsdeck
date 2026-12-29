// 作者：Lethe；创建日期：2026-12-21。
// 桌面内置说明、签名清单与 GitHub 发布正文共用一份结构化记录。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { compareVersion } = require('./update-security.cjs');

const CATEGORIES = [
  ['breaking', '破坏性变更'], ['upgrade', '升级提示'], ['feature', '新功能'],
  ['performance', '性能'], ['fix', '修复'],
];
const PLATFORM_NOTE = 'Rust 桌面客户端，包含 Windows x64 和 macOS Intel / Apple 芯片通用包。Mac 使用手动安装。';
const MAX_PAYLOAD_BASE64 = 65536;

function gitReader(root) {
  return args => {
    try {
      const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
      return result.status === 0 ? result.stdout.trim() : '';
    } catch { return ''; }
  };
}

function classify(subject, body = '') {
  if (/BREAKING[ -]CHANGE|^[a-z]+(?:\([^)]*\))?!:|破坏性变更|不兼容变更/i.test(`${subject}\n${body}`)) return 'breaking';
  if (/^feat(?:\([^)]*\))?:/i.test(subject)) return 'feature';
  if (/^fix(?:\([^)]*\))?:/i.test(subject)) return 'fix';
  if (/^perf(?:\([^)]*\))?:/i.test(subject)) return 'performance';
  if (/修复|修正|解决|避免|防止/.test(subject)) return 'fix';
  if (/性能|提速|降载|内存回收|缩减体积/.test(subject)) return 'performance';
  if (/^feat|新增|支持|实现|引入|增加/i.test(subject)) return 'feature';
  return 'upgrade';
}

function fromGit(version, date, git, currentTag = `desktop-v${version}`, pathspecs = []) {
  // 只选择 HEAD 可达且不高于当前版本的标签，排除本次标签，允许同版本抢先版作为稳定版基线。
  const tags = git(['tag', '--merged', 'HEAD', '--list', 'desktop-v*']).split(/\r?\n/)
    .map(tag => ({ tag, version: tag.match(/^desktop-v(\d+\.\d+\.\d+)(?:-beta(?:[.-]\d+)?)?$/)?.[1] }))
    .filter(tag => tag.version && tag.tag !== currentTag && compareVersion(tag.version, version) <= 0)
    .sort((a, b) => compareVersion(b.version, a.version));
  const range = tags.length ? `${tags[0].tag}..HEAD` : 'HEAD';
  const raw = git(['log', '--no-merges', '-n', '100', '--format=%s%x1f%b%x1e', range, '--', ...pathspecs]);
  const seen = new Set(), items = [];
  for (const entry of raw.split('\x1e')) {
    const [rawSubject, body = ''] = entry.trim().split('\x1f');
    const subject = (rawSubject || '').trim();
    const category = classify(subject, body);
    if (!subject || /^Merge\b/i.test(subject)) continue;
    if (category !== 'breaking' && (/^(?:docs|test|tests|ci|build|chore)(?:\([^)]*\))?!?:/i.test(subject)
      || /^(?:发布|同步版本|更新版本|版本号)|^(?:update|bump|release)(?:\s|$)|^(?:wip|test|更新|调整|修复|同步|小改动|无意义提交)$/i.test(subject))) continue;
    const title = subject.replace(/^[a-z]+(?:\([^)]*\))?!?:\s*/i, '').slice(0, 200);
    if (seen.has(title)) continue;
    seen.add(title);
    items.push({ category, title, description: title });
    if (items.length >= 24) break;
  }
  if (!items.length) items.push({ category: 'upgrade', title: '桌面客户端版本更新', description: `云舵桌面客户端 v${version} 已发布，请在发布页面查看版本信息。` });
  return { version, date, summary: items.slice(0, 3).map(item => item.title), items };
}

function validateRelease(release) {
  if (!release || !/^\d+\.\d+\.\d+$/.test(release.version) || !/^\d{4}-\d{2}-\d{2}$/.test(release.date)
    || !Array.isArray(release.summary) || !release.summary.every(text => typeof text === 'string' && text.trim())
    || !Array.isArray(release.items) || !release.items.length
    || !release.items.every(item => item && CATEGORIES.some(([key]) => key === item.category)
      && typeof item.title === 'string' && item.title.trim() && typeof item.description === 'string' && item.description.trim())) {
    throw Error('桌面结构化更新说明格式无效');
  }
  return release;
}

function plainNotes(release) {
  return [...release.summary, ...release.items.map(item => `${CATEGORIES.find(([key]) => key === item.category)[1]}：${item.title}；${item.description}`)]
    .join('\n').slice(0, 12000);
}

function markdown(release) {
  const escape = text => text.replace(/\r?\n/g, ' ').replace(/[\\`*_{}\[\]()<>#+!|]/g, '\\$&');
  const lines = [`## v${release.version} · ${release.date}`, '', ...release.summary.map(text => escape(text)), ''];
  for (const [key, label] of CATEGORIES) {
    const items = release.items.filter(item => item.category === key);
    if (!items.length) continue;
    lines.push(`### ${label}`, '', ...items.map(item => `- **${escape(item.title)}**：${escape(item.description)}`), '');
  }
  lines.push(PLATFORM_NOTE);
  return lines.join('\n');
}

function loadHistory(root) {
  const file = path.join(root, 'desktop-rust/src/desktop-releases.json');
  const history = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  if (!Array.isArray(history)) throw Error('桌面更新说明必须为数组');
  history.forEach(validateRelease);
  return history;
}

function upsertDesktopRelease(root, release) {
  validateRelease(release);
  const file = path.join(root, 'desktop-rust/src/desktop-releases.json');
  const history = loadHistory(root).filter(item => item.version !== release.version);
  history.push(release);
  history.sort((a, b) => compareVersion(b.version, a.version));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(history, null, 2) + '\n', 'utf8');
  return file;
}

function loadReleaseContent({ root, version, channel = 'stable', publishedAt = new Date().toISOString(), git = gitReader(root) }) {
  const history = loadHistory(root);
  const current = history.find(item => item.version === version)
    || fromGit(version, publishedAt.slice(0, 10), git, `desktop-v${version}${channel === 'beta' ? '-beta' : ''}`);
  const releases = [current, ...history.filter(item => compareVersion(item.version, version) < 0)
    .sort((a, b) => compareVersion(b.version, a.version))].slice(0, 30);
  return { current, releases, releaseNotes: plainNotes(current), releaseBody: markdown(current) };
}

function payloadBase64Length(payload) {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64').length;
}

function fitPayload(payload) {
  // 计算完整平台清单，包含 Mac 的额外安装包字段；先去掉最旧的历史版本。
  const fitted = { ...payload, releases: payload.releases.slice(0, 30) };
  while (payloadBase64Length(fitted) >= MAX_PAYLOAD_BASE64 && fitted.releases.length > 1) fitted.releases.pop();
  if (payloadBase64Length(fitted) >= MAX_PAYLOAD_BASE64) {
    // 单个版本过大时保留精简的当前版本，避免签名后旧客户端拒收。
    const current = fitted.releases[0];
    fitted.releases = [{ ...current, summary: current.summary.slice(0, 3).map(text => text.slice(0, 500)),
      items: current.items.slice(0, 8).map(item => ({ category: item.category, title: item.title.slice(0, 120), description: item.description.slice(0, 600) })) }];
    fitted.releaseNotes = plainNotes(fitted.releases[0]);
  }
  if (payloadBase64Length(fitted) >= MAX_PAYLOAD_BASE64) throw Error('当前版本更新清单仍超过大小上限，请精简当前版本说明');
  return fitted;
}

module.exports = { CATEGORIES, PLATFORM_NOTE, gitReader, classify, fromGit, plainNotes, markdown, loadHistory, upsertDesktopRelease, loadReleaseContent, payloadBase64Length, fitPayload, validateRelease };
