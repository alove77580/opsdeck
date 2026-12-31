// 作者：Lethe；创建日期：2026-12-18。
// 本地与流水线共用发布入口；先准备验签文件，发布时先上传完整草稿，最后才公开。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fmt = require('./plugin-format-v2.cjs');
const themeFmt = require('./theme-format-v2.cjs');
const security = require('./update-security.cjs');
const notes = require('./desktop-release-notes.cjs');
const root = path.resolve(__dirname, '..');
const repo = process.env.GITHUB_RELEASE_REPO || 'alove77580/opsdeck';
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function key(kind) {
  const variable = kind === 'desktop' ? 'OPSDECK_UPDATE_SIGNING_KEY' : 'OPSDECK_PLUGIN_SIGNING_KEY';
  const file = path.join(root, '.local', kind === 'desktop' ? 'desktop-signing/private.pem' : 'plugin-signing/private.pem');
  const value = process.env[variable] || (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  if (!value) throw Error(`缺少${kind === 'desktop' ? '桌面' : '插件'}发布签名私钥，请配置 ${variable}，不能生成替代密钥`);
  const publicKey = fs.readFileSync(path.join(root, 'scripts', kind === 'desktop' ? 'update-public.pem' : 'plugin-public.pem'));
  if (!crypto.createPublicKey(value).export({ type: 'spki', format: 'der' }).equals(crypto.createPublicKey(publicKey).export({ type: 'spki', format: 'der' }))) throw Error('发布私钥与客户端内置公钥不匹配');
  return value;
}
function sign(payload, privateKey) {
  const data = Buffer.from(JSON.stringify(payload));
  return { payload: data.toString('base64'), signature: crypto.sign(null, data, privateKey).toString('base64') };
}
function write(directory, name, value) { fs.writeFileSync(path.join(directory, name), JSON.stringify(value, null, 2) + '\n'); }
function describe(file) {
  const bytes = fs.readFileSync(file);
  return { url: path.basename(file), size: bytes.length, sha512: crypto.createHash('sha512').update(bytes).digest('base64') };
}
function safeDirectory(directory) {
  const resolved = path.resolve(directory), relative = path.relative(root, resolved);
  if (!relative.startsWith('.local' + path.sep) || relative.includes('..')) throw Error('发布暂存目录必须在本项目 .local 下');
  if (fs.existsSync(resolved)) throw Error('发布暂存目录已存在，请指定新的目录，防止混入旧附件');
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}
function prepareDesktop(input, output, channel = 'stable') {
  if (!['stable', 'beta'].includes(channel)) throw Error('发布通道必须为 stable 或 beta');
  const privateKey = key('desktop');
  const version = json(path.join(root, 'desktop-rust/package.json')).version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('桌面版本格式无效');
  const inputFiles = fs.readdirSync(input, { recursive: true }).filter(name => /\.(exe|zip|dmg)$/.test(name));
  const names = [`OpsDeck-${version}-win-x64.exe`, `OpsDeck-${version}-mac-universal.zip`, `OpsDeck-${version}-mac-universal.dmg`];
  const sourceFiles = names.map(name => {
    const matches = inputFiles.filter(file => path.basename(file) === name);
    if (matches.length !== 1) throw Error(`必须提供唯一的双平台构建附件：${name}`);
    return path.join(input, matches[0]);
  });
  const target = safeDirectory(output);
  for (const file of sourceFiles) fs.copyFileSync(file, path.join(target, path.basename(file)));
  const publishedAt = new Date().toISOString();
  const content = notes.loadReleaseContent({ root, version, channel, publishedAt });
  const tag = `desktop-v${version}${channel === 'beta' ? '-beta' : ''}`;
  if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== tag) throw Error('触发标签与源码版本、发布通道不一致');
  for (const platform of ['windows', 'mac']) {
    const mac = platform === 'mac';
    let payload = { schemaVersion: 1, platform, arch: mac ? 'universal' : 'x64', channel, version,
      files: [describe(path.join(target, names[mac ? 1 : 0]))], publishedAt, releaseNotes: content.releaseNotes, releases: content.releases,
      releaseUrl: `https://github.com/${repo}/releases/tag/${tag}` };
    if (mac) { payload.installMode = 'manual'; payload.downloads = [describe(path.join(target, names[2]))]; }
    payload = notes.fitPayload(payload);
    const envelope = sign(payload, privateKey);
    security.verifyManifest(envelope, fs.readFileSync(path.join(root, 'scripts/update-public.pem')), platform, payload.arch);
    write(target, `desktop-${platform}.json`, envelope);
  }
  write(target, 'release-plan.json', { kind: 'desktop', tag, channel, repository: repo, version, releaseBody: content.releaseBody });
  console.log(`已准备双平台签名发布附件：${target}`);
  return target;
}
function prepareServer(input, output, channel = 'stable') {
  const server = require('./server-release.cjs');
  if (!['stable', 'beta'].includes(channel)) throw Error('发布通道无效');
  const privateKey = key('desktop'), version = server.version();
  const target = safeDirectory(output), assets = [];
  const inputFiles = fs.readdirSync(input, { recursive: true });
  for (const arch of ['amd64', 'arm64']) {
    const name = server.assetName(version, arch), matches = inputFiles.filter(file => path.basename(file) === name);
    if (matches.length !== 1) throw Error(`必须提供唯一更新附件：${name}`);
    const bytes = fs.readFileSync(path.join(input, matches[0]));
    fs.writeFileSync(path.join(target, name), bytes);
    assets.push({ arch, name, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
  }
  const tag = `server-v${version}${channel === 'beta' && !version.includes('-') ? '-beta' : ''}`;
  if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== tag) throw Error('触发标签与源码版本、通道不一致');
  const extraFiles = [];
  for (const fpkLabel of ['x86', 'arm']) {
    const fpkName = `OpsDeck-fnos-${version}-${fpkLabel}.fpk`;
    const matches = inputFiles.filter(file => path.basename(file) === fpkName);
    if (matches.length > 1) throw Error(`存在重复的飞牛安装包附件：${fpkName}`);
    if (matches.length === 1) {
      fs.copyFileSync(path.join(input, matches[0]), path.join(target, fpkName));
      extraFiles.push(fpkName);
    }
  }
  const { buildServerReleaseContent } = require('./component-release-notes.cjs');
  const notes = buildServerReleaseContent({ root, version, channel, hasFnos: extraFiles.length > 0 });
  const payload = { schemaVersion: 1, edition: 'oss', version, channel, assets, releaseNotes: notes.releaseNotes };
  const plan = { kind: 'server', tag, channel, repository: repo, version, releaseBody: notes.releaseBody, ...(extraFiles.length ? { extraFiles } : {}) };
  server.verify(payload, target, plan);
  write(target, 'server-release.json', sign(payload, privateKey));
  write(target, 'release-plan.json', plan);
  verifyPrepared(target, plan);
  return target;
}
async function fetchLatestPluginRelease(channel, repoName = repo) {
  const api = `https://api.github.com/repos/${repoName}`;
  const secret = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || (() => {
    const res = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8', windowsHide: true });
    return res.status === 0 ? res.stdout.trim() : '';
  })();
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'OpsDeck-Release' };
  if (secret) headers.Authorization = `Bearer ${secret}`;
  const releases = [];
  for (let page = 1; page <= 10; page++) {
    const res = await fetch(`${api}/releases?per_page=100&page=${page}`, { headers, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw Error(`读取已发布插件 Release 失败（HTTP ${res.status}）`);
    const batch = await res.json();
    releases.push(...batch);
    if (batch.length < 100) break;
  }
  return releases
    .filter(item => !item.draft && item.tag_name.startsWith('plugins-v') && item.prerelease === (channel === 'beta'))
    .sort((a, b) => b.published_at.localeCompare(a.published_at))[0] || null;
}
async function downloadReleaseAssetBytes(asset, repoName = repo) {
  if (!asset || typeof asset.browser_download_url !== 'string' || !asset.browser_download_url.startsWith(`https://github.com/${repoName}/releases/download/`)) {
    throw Error(`已发布附件地址无效：${asset?.name || '未知'}`);
  }
  const urls = process.env.GITHUB_ACTIONS === 'true'
    ? [asset.browser_download_url, `https://gh-proxy.com/${asset.browser_download_url}`]
    : [`https://gh-proxy.com/${asset.browser_download_url}`, asset.browser_download_url];
  let failure;
  for (const address of urls) {
    try {
      const response = await fetch(address, { signal: AbortSignal.timeout(30000) });
      if (!response.ok) throw Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) { failure = error; }
  }
  throw Error(`下载已发布附件失败（${asset.name}）：${failure?.message || failure}`);
}
async function preparePlugins(output, channel = 'stable', pluginFilter = '') {
  if (!['stable', 'beta'].includes(channel)) throw Error('发布通道必须为 stable 或 beta');
  const rawFilter = String(pluginFilter || '').trim();
  const isAll = !rawFilter || rawFilter.toLowerCase() === 'all';
  const selectedDirs = isAll ? [] : [...new Set(rawFilter.split(/[\s,，]+/).map(item => item.trim()).filter(Boolean))];
  for (const name of selectedDirs) {
    if (!/^[a-z][a-z0-9.-]{0,99}$/.test(name) || !fs.existsSync(path.join(root, 'plugins-v2', name, 'plugin.json'))) {
      throw Error(`指定的插件目录无效或不存在：${name}`);
    }
  }
  const privateKey = key('plugin');
  const publicKey = fs.readFileSync(path.join(root, 'scripts/plugin-public.pem'));
  const tools = require('./plugin-tools-v2.cjs');
  const target = safeDirectory(output), plugins = [];
  const selectedIds = new Set();
  // 指定插件子集时（stable / beta 通用）仅重构建所选插件，并沿用对应通道上一版其余已发布包。
  const candidates = selectedDirs.length > 0
    ? selectedDirs.sort((a, b) => a.localeCompare(b))
    : fs.readdirSync(path.join(root, 'plugins-v2'), { withFileTypes: true }).filter(item => item.isDirectory()).map(item => item.name).sort((a, b) => a.localeCompare(b));
  for (const name of candidates) {
    if (!fs.existsSync(path.join(root, 'plugins-v2', name, 'plugin.json'))) continue;
    const pkg = tools.build(name);
    const manifest = pkg.manifest;
    const release = { manifest, url: `plugins/${manifest.id}/versions/${manifest.version}/package.opsp`, size: pkg.raw.length, sha256: fmt.sha256(pkg.raw), revoked: false };
    const asset = `${manifest.id}-${manifest.version}`;
    fs.writeFileSync(path.join(target, asset + '.opsp'), pkg.raw);
    write(target, asset + '.release.json', sign({ schemaVersion: 1, ...release }, privateKey));
    plugins.push(release);
    selectedIds.add(manifest.id);
  }
  if (!plugins.length) throw Error('未找到可发布的独立插件');
  let carriedCount = 0;
  if (selectedDirs.length > 0) {
    const channelLabel = channel === 'beta' ? '测试版' : '稳定版';
    const catalogName = channel === 'beta' ? 'catalog-v2-beta.json' : 'catalog-v2.json';
    const previous = await fetchLatestPluginRelease(channel, repo);
    if (previous) {
      const catAsset = previous.assets.find(item => item.name === catalogName);
      if (!catAsset) throw Error(`上一${channelLabel}发布 ${previous.tag_name} 缺少 ${catalogName}`);
      const oldCatalog = fmt.verify(JSON.parse((await downloadReleaseAssetBytes(catAsset, repo)).toString('utf8')), publicKey);
      if (oldCatalog.schemaVersion !== 1 || oldCatalog.channel !== channel || !Array.isArray(oldCatalog.plugins)) {
        throw Error(`上一${channelLabel}插件目录格式无效`);
      }
      for (const oldItem of oldCatalog.plugins) {
        if (selectedIds.has(oldItem.manifest.id)) continue;
        if (oldItem.revoked) {
          plugins.push(oldItem);
          carriedCount++;
          continue;
        }
        const manifest = fmt.manifest(oldItem.manifest);
        const assetBase = `${manifest.id}-${manifest.version}`;
        const opspAsset = previous.assets.find(item => item.name === `${assetBase}.opsp`);
        const relAsset = previous.assets.find(item => item.name === `${assetBase}.release.json`);
        if (!opspAsset || !relAsset) throw Error(`上一${channelLabel}缺少插件 ${assetBase} 附件，无法安全沿用`);
        const opspBytes = await downloadReleaseAssetBytes(opspAsset, repo);
        if (opspBytes.length !== oldItem.size || fmt.sha256(opspBytes) !== oldItem.sha256 || JSON.stringify(fmt.unpack(opspBytes).manifest) !== JSON.stringify(manifest)) {
          throw Error(`沿用${channelLabel}插件 ${assetBase}.opsp 校验失败`);
        }
        const relBytes = await downloadReleaseAssetBytes(relAsset, repo);
        const relVerified = fmt.verify(JSON.parse(relBytes.toString('utf8')), publicKey);
        if (relVerified.url !== oldItem.url || relVerified.sha256 !== oldItem.sha256 || JSON.stringify(relVerified.manifest) !== JSON.stringify(manifest)) {
          throw Error(`沿用${channelLabel}插件 ${assetBase}.release.json 校验失败`);
        }
        fs.writeFileSync(path.join(target, `${assetBase}.opsp`), opspBytes);
        fs.writeFileSync(path.join(target, `${assetBase}.release.json`), relBytes);
        plugins.push(oldItem);
        carriedCount++;
      }
    } else {
      console.log(`提示：当前 ${channel} 通道尚无历史发布，将仅发布所选插件。`);
    }
  }
  plugins.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
  const revision = Date.now(), tag = `plugins-v${revision}${channel === 'beta' ? '-beta' : ''}`;
  const catalog = { schemaVersion: 1, revision, channel, publishedAt: new Date().toISOString(), plugins };
  write(target, channel === 'beta' ? 'catalog-v2-beta.json' : 'catalog-v2.json', sign(catalog, privateKey));
  const plan = {
    kind: 'plugins',
    tag,
    channel,
    repository: repo,
    revision,
    ...(selectedDirs.length > 0 ? { selectedPlugins: [...selectedIds].sort() } : {}),
  };
  write(target, 'release-plan.json', plan);
  const modeNote = selectedDirs.length === 0
    ? '全量'
    : `${channel} 更新：${selectedDirs.join(', ')}，沿用线上 ${carriedCount} 款`;
  console.log(`已准备 ${plugins.length} 个签名开源插件（${modeNote}）：${target}`);
  return target;
}
function parseThemeRevision(tag, channel) {
  const pattern = channel === 'beta' ? /^themes-v(\d+)-beta$/ : /^themes-v(\d+)$/;
  const match = String(tag || '').match(pattern);
  if (!match) return 0;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}
async function fetchThemeReleaseState(channel, repoName = repo) {
  const api = `https://api.github.com/repos/${repoName}`;
  const secret = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || (() => {
    const res = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8', windowsHide: true });
    return res.status === 0 ? res.stdout.trim() : '';
  })();
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'OpsDeck-Release' };
  if (secret) headers.Authorization = `Bearer ${secret}`;
  const releases = [];
  for (let page = 1; page <= 10; page++) {
    const res = await fetch(`${api}/releases?per_page=100&page=${page}`, { headers, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw Error(`读取已发布主题 Release 失败（HTTP ${res.status}）`);
    const batch = await res.json();
    releases.push(...batch);
    if (batch.length < 100) break;
  }
  const channelReleases = releases
    .filter(item => !item.draft && item.tag_name.startsWith('themes-v') && item.prerelease === (channel === 'beta'))
    .sort((a, b) => b.published_at.localeCompare(a.published_at));
  const maxRevision = channelReleases.reduce((max, item) => Math.max(max, parseThemeRevision(item.tag_name, channel)), 0);
  return { latest: channelReleases[0] || null, maxRevision };
}
async function prepareThemes(output, channel = 'stable', themeFilter = '') {
  if (!['stable', 'beta'].includes(channel)) throw Error('发布通道必须为 stable 或 beta');
  const rawFilter = String(themeFilter || '').trim();
  const isAll = !rawFilter || rawFilter.toLowerCase() === 'all';
  const selectedDirs = isAll ? [] : [...new Set(rawFilter.split(/[\s,，]+/).map(item => item.trim()).filter(Boolean))];
  for (const name of selectedDirs) {
    if (!themeFmt.ID.test(name) || !fs.existsSync(path.join(root, 'themes-v2', name, 'theme.json'))) {
      throw Error(`指定的主题目录无效或不存在：${name}`);
    }
  }
  const privateKey = key('plugin');
  const publicKey = fs.readFileSync(path.join(root, 'scripts/plugin-public.pem'));
  const tools = require('./theme-tools-v2.cjs');
  const target = safeDirectory(output), themes = [];
  const selectedIds = new Set();
  const candidates = selectedDirs.length > 0 ? selectedDirs.sort((a, b) => a.localeCompare(b)) : tools.listThemes();
  for (const name of candidates) {
    if (!fs.existsSync(path.join(root, 'themes-v2', name, 'theme.json'))) continue;
    const pkg = tools.build(name);
    const manifest = pkg.manifest;
    const assetBase = `${manifest.id}-${manifest.version}`;
    const asset = `${assetBase}.ostp`;
    const release = {
      manifest,
      url: `themes/${manifest.id}/versions/${manifest.version}/package.ostp`,
      asset,
      size: pkg.raw.length,
      sha256: themeFmt.sha256(pkg.raw),
      revoked: false,
    };
    if (manifest.preview) {
      const previewAsset = themeFmt.previewAssetName(manifest);
      fs.writeFileSync(path.join(target, previewAsset), pkg.files.get(manifest.preview));
      release.previewAsset = previewAsset;
    }
    fs.writeFileSync(path.join(target, asset), pkg.raw);
    write(target, `${assetBase}.release.json`, sign({ schemaVersion: 1, kind: 'theme-release', ...release }, privateKey));
    themes.push(release);
    selectedIds.add(manifest.id);
  }
  if (!themes.length) throw Error('未找到可发布的主题扩展包');
  let carriedCount = 0;
  let previousCatalogRevision = 0;
  const channelLabel = channel === 'beta' ? '测试版' : '稳定版';
  const catalogName = channel === 'beta' ? 'themes-catalog-beta.json' : 'themes-catalog.json';
  const { latest: previous, maxRevision } = await fetchThemeReleaseState(channel, repo);
  if (previous) {
    const catAsset = previous.assets.find(item => item.name === catalogName);
    if (!catAsset && selectedDirs.length > 0) throw Error(`上一${channelLabel}发布 ${previous.tag_name} 缺少 ${catalogName}`);
    if (catAsset) {
      const oldCatalog = themeFmt.verify(JSON.parse((await downloadReleaseAssetBytes(catAsset, repo)).toString('utf8')), publicKey);
      if (oldCatalog.schemaVersion !== 1 || oldCatalog.kind !== 'theme-catalog' || oldCatalog.channel !== channel || !Array.isArray(oldCatalog.themes)) {
        throw Error(`上一${channelLabel}主题目录格式无效`);
      }
      previousCatalogRevision = Number.isSafeInteger(oldCatalog.revision) && oldCatalog.revision > 0 ? oldCatalog.revision : 0;
      if (selectedDirs.length > 0) {
        for (const oldItem of oldCatalog.themes) {
          if (selectedIds.has(oldItem.manifest.id)) continue;
          if (oldItem.revoked) {
            themes.push(oldItem);
            carriedCount++;
            continue;
          }
          const manifest = themeFmt.manifest(oldItem.manifest);
          const assetBase = `${manifest.id}-${manifest.version}`;
          const ostpName = `${assetBase}.ostp`;
          const relName = `${assetBase}.release.json`;
          if (oldItem.asset !== ostpName || oldItem.url !== `themes/${manifest.id}/versions/${manifest.version}/package.ostp`) {
            throw Error(`沿用${channelLabel}主题 ${assetBase} 目录地址无效`);
          }
          const ostpAsset = previous.assets.find(item => item.name === ostpName);
          const relAsset = previous.assets.find(item => item.name === relName);
          if (!ostpAsset || !relAsset) throw Error(`上一${channelLabel}缺少主题 ${assetBase} 附件，无法安全沿用`);
          const ostpBytes = await downloadReleaseAssetBytes(ostpAsset, repo);
          const unpacked = themeFmt.unpack(ostpBytes);
          if (ostpBytes.length !== oldItem.size || themeFmt.sha256(ostpBytes) !== oldItem.sha256 || JSON.stringify(unpacked.manifest) !== JSON.stringify(manifest)) {
            throw Error(`沿用${channelLabel}主题 ${ostpName} 校验失败`);
          }
          const relBytes = await downloadReleaseAssetBytes(relAsset, repo);
          const relVerified = themeFmt.verify(JSON.parse(relBytes.toString('utf8')), publicKey);
          if (
            relVerified.schemaVersion !== 1 ||
            relVerified.kind !== 'theme-release' ||
            relVerified.url !== oldItem.url ||
            relVerified.asset !== oldItem.asset ||
            relVerified.previewAsset !== oldItem.previewAsset ||
            relVerified.size !== oldItem.size ||
            relVerified.sha256 !== oldItem.sha256 ||
            relVerified.revoked !== false ||
            JSON.stringify(relVerified.manifest) !== JSON.stringify(manifest)
          ) {
            throw Error(`沿用${channelLabel}主题 ${relName} 校验失败`);
          }
          if (manifest.preview) {
            const expectedPreview = themeFmt.previewAssetName(manifest);
            if (oldItem.previewAsset !== expectedPreview) throw Error(`沿用${channelLabel}主题 ${assetBase} 预览图附件名无效`);
            const previewEntry = previous.assets.find(item => item.name === expectedPreview);
            if (!previewEntry) throw Error(`上一${channelLabel}缺少主题预览图 ${expectedPreview}，无法安全沿用`);
            const previewBytes = await downloadReleaseAssetBytes(previewEntry, repo);
            if (!previewBytes.equals(unpacked.files.get(manifest.preview))) {
              throw Error(`沿用${channelLabel}主题预览图 ${expectedPreview} 校验失败`);
            }
            fs.writeFileSync(path.join(target, expectedPreview), previewBytes);
          } else if (oldItem.previewAsset !== undefined) {
            throw Error(`沿用${channelLabel}主题 ${assetBase} 存在未声明的预览图附件`);
          }
          fs.writeFileSync(path.join(target, ostpName), ostpBytes);
          fs.writeFileSync(path.join(target, relName), relBytes);
          themes.push(oldItem);
          carriedCount++;
        }
      }
    }
  } else if (selectedDirs.length > 0) {
    console.log(`提示：当前 ${channel} 通道尚无历史主题发布，将仅发布所选主题。`);
  }
  themes.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
  const revision = Math.max(maxRevision, previousCatalogRevision) + 1;
  const tag = `themes-v${revision}${channel === 'beta' ? '-beta' : ''}`;
  const catalog = { schemaVersion: 1, kind: 'theme-catalog', revision, channel, publishedAt: new Date().toISOString(), themes };
  write(target, channel === 'beta' ? 'themes-catalog-beta.json' : 'themes-catalog.json', sign(catalog, privateKey));
  const plan = {
    kind: 'themes',
    tag,
    channel,
    repository: repo,
    revision,
    ...(selectedDirs.length > 0 ? { selectedThemes: [...selectedIds].sort() } : {}),
  };
  write(target, 'release-plan.json', plan);
  verifyPrepared(target, plan);
  const modeNote = selectedDirs.length === 0
    ? '全量'
    : `${channel} 更新：${selectedDirs.join(', ')}，沿用线上 ${carriedCount} 款`;
  console.log(`已准备 ${themes.length} 个签名主题扩展包（${modeNote}）：${target}`);
  return target;
}
function token() {
  if (process.env.GITHUB_TOKEN || process.env.GH_TOKEN) return process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const result = spawnSync('gh', ['auth', 'token'], { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0 || !result.stdout.trim()) throw Error('请先登录 GitHub CLI 或设置 GITHUB_TOKEN');
  return result.stdout.trim();
}
async function publish(directory) {
  const plan = json(path.join(directory, 'release-plan.json'));
  verifyPrepared(directory, plan);
  if (plan.repository !== repo || !/^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/.test(repo) || !['stable', 'beta'].includes(plan.channel)) throw Error('发布计划的仓库或通道无效');
  const secret = token();
  const request = async (address, method = 'GET', body, binary = false) => {
    const response = await fetch(address, { method, headers: { Authorization: `Bearer ${secret}`, Accept: 'application/vnd.github+json', 'Content-Type': binary ? 'application/octet-stream' : 'application/json', 'User-Agent': 'OpsDeck-Release' }, body: body === undefined ? undefined : binary ? body : JSON.stringify(body), signal: AbortSignal.timeout(180000) });
    if (!response.ok) throw Error(`GitHub 发布请求失败（HTTP ${response.status}），未公开草稿`);
    return response.status === 204 ? null : response.json();
  };
  const api = `https://api.github.com/repos/${repo}`;
  if (plan.kind === 'plugins') {
    // 全量目录不得意外撤回已有插件、复活撤回项或替换同版本内容。
    const releases = [];
    for (let page = 1; page <= 10; page++) {
      const batch = await request(`${api}/releases?per_page=100&page=${page}`);
      releases.push(...batch);
      if (batch.length < 100) break;
    }
    const previous = releases.filter(item => !item.draft && item.tag_name.startsWith('plugins-v') && item.prerelease === (plan.channel === 'beta')).sort((a,b) => b.published_at.localeCompare(a.published_at))[0];
    if (previous) {
      const name = plan.channel === 'beta' ? 'catalog-v2-beta.json' : 'catalog-v2.json';
      const asset = previous.assets.find(item => item.name === name);
      if (!asset || !asset.browser_download_url.startsWith(`https://github.com/${repo}/releases/download/`)) throw Error('已发布插件目录不可确认，停止发布');
      let old, failure;
      for (const address of [`https://gh-proxy.com/${asset.browser_download_url}`,asset.browser_download_url]) {
        try {
          const response = await fetch(address,{ signal: AbortSignal.timeout(15000) });
          if (!response.ok) throw Error('读取上次插件目录失败');
          old = fmt.verify(await response.json(),fs.readFileSync(path.join(root,'scripts/plugin-public.pem'))); break;
        } catch (error) { failure=error; }
      }
      if (!old) throw failure;
      const next = fmt.verify(json(path.join(directory,name)),fs.readFileSync(path.join(root,'scripts/plugin-public.pem')));
      if (next.revision <= old.revision || old.channel !== next.channel) throw Error('插件目录版本倒退或通道不一致');
      for (const item of old.plugins) {
        const updated = next.plugins.find(entry => entry.manifest.id === item.manifest.id);
        if (!updated || item.revoked && !updated.revoked || fmt.compareVersion(updated.manifest.version,item.manifest.version) < 0 || updated.manifest.version === item.manifest.version && updated.sha256 !== item.sha256) throw Error(`插件 ${item.manifest.id} 存在撤回、降级或同版本替换冲突，请增加版本或明确处理撤回目录`);
      }
    }
  } else if (plan.kind === 'themes') {
    // 主题目录同样不得意外撤回已有项、复活撤回项或替换同版本内容。
    const releases = [];
    for (let page = 1; page <= 10; page++) {
      const batch = await request(`${api}/releases?per_page=100&page=${page}`);
      releases.push(...batch);
      if (batch.length < 100) break;
    }
    const previous = releases.filter(item => !item.draft && item.tag_name.startsWith('themes-v') && item.prerelease === (plan.channel === 'beta')).sort((a,b) => b.published_at.localeCompare(a.published_at))[0];
    if (previous) {
      const name = plan.channel === 'beta' ? 'themes-catalog-beta.json' : 'themes-catalog.json';
      const asset = previous.assets.find(item => item.name === name);
      if (!asset || !asset.browser_download_url.startsWith(`https://github.com/${repo}/releases/download/`)) throw Error('已发布主题目录不可确认，停止发布');
      let old, failure;
      for (const address of [`https://gh-proxy.com/${asset.browser_download_url}`,asset.browser_download_url]) {
        try {
          const response = await fetch(address,{ signal: AbortSignal.timeout(15000) });
          if (!response.ok) throw Error('读取上次主题目录失败');
          old = themeFmt.verify(await response.json(),fs.readFileSync(path.join(root,'scripts/plugin-public.pem'))); break;
        } catch (error) { failure=error; }
      }
      if (!old) throw failure;
      const next = themeFmt.verify(json(path.join(directory,name)),fs.readFileSync(path.join(root,'scripts/plugin-public.pem')));
      if (next.revision <= old.revision || old.channel !== next.channel || old.kind !== 'theme-catalog' || next.kind !== 'theme-catalog') throw Error('主题目录版本倒退、类型或通道不一致');
      for (const item of old.themes) {
        const updated = next.themes.find(entry => entry.manifest.id === item.manifest.id);
        if (!updated || item.revoked && !updated.revoked || themeFmt.compareVersion(updated.manifest.version,item.manifest.version) < 0 || updated.manifest.version === item.manifest.version && updated.sha256 !== item.sha256) throw Error(`主题 ${item.manifest.id} 存在撤回、降级或同版本替换冲突，请增加版本或明确处理撤回目录`);
      }
    }
  }
  // 禁止覆盖已存在的版本；失败草稿也需要管理员检查后处理。
  const existing = await fetch(`${api}/releases/tags/${encodeURIComponent(plan.tag)}`, { headers: { Authorization: `Bearer ${secret}`, Accept: 'application/vnd.github+json' } });
  if (existing.status !== 404) throw Error('此发布标签已存在或状态不可确认，禁止覆盖版本');
  const body = (plan.kind === 'desktop' || plan.kind === 'server') && typeof plan.releaseBody === 'string' && plan.releaseBody.trim()
    ? plan.releaseBody
    : plan.kind === 'server'
      ? (plan.extraFiles?.length ? '开源私有部署服务端发布包，包含 Linux amd64 / arm64 Docker 更新包及飞牛 fnOS 原生 .fpk 安装包（x86 / arm，当前为未签名手动安装包）。' : '开源私有部署 Docker 更新包，仅包含 Linux amd64 / arm64 后端与 Web 工作台。')
    : plan.kind === 'plugins' && Array.isArray(plan.selectedPlugins) && plan.selectedPlugins.length > 0
      ? `${plan.channel === 'beta' ? '测试版' : '稳定版'}通道更新签名插件：${plan.selectedPlugins.join('、')}（其余已上线插件沿用上一${plan.channel === 'beta' ? '测试版' : '稳定版'}原包）。`
      : plan.kind === 'themes'
        ? (Array.isArray(plan.selectedThemes) && plan.selectedThemes.length > 0
          ? `${plan.channel === 'beta' ? '测试版' : '稳定版'}通道更新签名主题扩展包：${plan.selectedThemes.join('、')}（其余已上线主题沿用上一${plan.channel === 'beta' ? '测试版' : '稳定版'}原包）。`
          : '完整签名主题扩展包目录与纯静态主题包（.ostp）。')
        : '完整签名插件目录与独立开源插件包。';
  const release = await request(`${api}/releases`, 'POST', { tag_name: plan.tag, target_commitish: process.env.GITHUB_SHA || 'main', name: plan.tag, draft: true, prerelease: plan.channel === 'beta', body });
  try {
    for (const name of fs.readdirSync(directory).filter(name => name !== 'release-plan.json')) {
      const bytes = fs.readFileSync(path.join(directory, name));
      const asset = await request(`${release.upload_url.split('{')[0]}?name=${encodeURIComponent(name)}`, 'POST', bytes, true);
      if (asset.size !== bytes.length || asset.state !== 'uploaded') throw Error(`GitHub 附件校验失败：${name}`);
      if (asset.digest && asset.digest !== `sha256:${crypto.createHash('sha256').update(bytes).digest('hex')}`) throw Error(`GitHub 附件摘要不符：${name}`);
      if (plan.kind === 'server') {
        // 从草稿重新下载核验实际字节和签名，确认完整后才允许公开。
        const response = await fetch(`${api}/releases/assets/${asset.id}`, { headers: { Authorization: `Bearer ${secret}`, Accept: 'application/octet-stream' }, signal: AbortSignal.timeout(180000) });
        if (!response.ok) throw Error('草稿附件回读失败');
        const received = Buffer.from(await response.arrayBuffer());
        if (!received.equals(bytes)) throw Error('草稿回读与本地附件不一致');
        if (name === 'server-release.json') fmt.verify(JSON.parse(received), fs.readFileSync(path.join(root, 'scripts/update-public.pem')));
      }
    }
    await request(`${api}/releases/${release.id}`, 'PATCH', { draft: false, make_latest: plan.kind === 'desktop' && plan.channel === 'stable' ? 'true' : 'false' });
    console.log(`已公开 GitHub Release：${plan.tag}`);
  } catch (error) { throw Error(`${error.message}；保留草稿 ${plan.tag}，旧发布不受影响`); }
}
// 上传之前再次验签、核对实际附件内容，防止暂存目录被更换或混入其他文件。
function verifyPrepared(directory, plan = json(path.join(directory, 'release-plan.json'))) {
  const expected = new Set(['release-plan.json']);
  const readSigned = (name, keyFile) => {
    expected.add(name);
    return fmt.verify(json(path.join(directory,name)), fs.readFileSync(path.join(root,'scripts',keyFile)));
  };
  if (plan.kind === 'desktop') {
    if (plan.tag !== `desktop-v${plan.version}${plan.channel === 'beta' ? '-beta' : ''}`) throw Error('桌面发布标签无效');
    if (typeof plan.releaseBody !== 'string' || !plan.releaseBody.trim()) throw Error('桌面发布缺少更新说明正文，请重新准备发布附件');
    for (const platform of ['windows','mac']) {
      const name = `desktop-${platform}.json`;
      readSigned(name,'update-public.pem');
      const payload = security.verifyManifest(json(path.join(directory,name)),fs.readFileSync(path.join(root,'scripts/update-public.pem')),platform,platform === 'mac' ? 'universal' : 'x64');
      if (payload.version !== plan.version || payload.channel !== plan.channel) throw Error('发布版本或通道不一致');
      for (const file of [...payload.files,...(payload.downloads || [])]) {
        expected.add(file.url);
        const actual = describe(path.join(directory,file.url));
        if (actual.size !== file.size || actual.sha512 !== file.sha512) throw Error('安装包与签名不一致');
      }
    }
  } else if (plan.kind === 'server') {
    const payload = readSigned('server-release.json', 'update-public.pem');
    require('./server-release.cjs').verify(payload, directory, plan);
    for (const file of payload.assets) expected.add(file.name);
    if (plan.extraFiles !== undefined) {
      if (!Array.isArray(plan.extraFiles)) throw Error('服务端附加附件列表无效');
      for (const name of plan.extraFiles) {
        if (name !== `OpsDeck-fnos-${plan.version}-x86.fpk` && name !== `OpsDeck-fnos-${plan.version}-arm.fpk`) {
          throw Error(`服务端附加附件名称无效：${name}`);
        }
        const stat = fs.lstatSync(path.join(directory, name));
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size <= 0 || stat.size > 512 * 1024 * 1024) {
          throw Error(`服务端附加附件异常：${name}`);
        }
        expected.add(name);
      }
    }
  } else if (plan.kind === 'plugins') {
    if (plan.tag !== `plugins-v${plan.revision}${plan.channel === 'beta' ? '-beta' : ''}`) throw Error('插件发布标签无效');
    const catalog = readSigned(plan.channel === 'beta' ? 'catalog-v2-beta.json' : 'catalog-v2.json','plugin-public.pem');
    if (catalog.channel !== plan.channel || catalog.revision !== plan.revision || catalog.schemaVersion !== 1 || !catalog.plugins.length) throw Error('插件目录与发布计划不一致');
    if (plan.selectedPlugins !== undefined) {
      if (!Array.isArray(plan.selectedPlugins) || !plan.selectedPlugins.length) throw Error('插件更新计划的 selectedPlugins 列表无效');
      for (const id of plan.selectedPlugins) if (!catalog.plugins.some(item => item.manifest.id === id)) throw Error(`插件目录缺少计划更新的插件：${id}`);
    }
    for (const release of catalog.plugins) {
      if (release.revoked) continue;
      const manifest = fmt.manifest(release.manifest), name = `${manifest.id}-${manifest.version}`;
      const signed = readSigned(name+'.release.json','plugin-public.pem');
      if (signed.url !== release.url || signed.sha256 !== release.sha256 || JSON.stringify(signed.manifest) !== JSON.stringify(manifest)) throw Error('插件发布签名与目录不一致');
      expected.add(name+'.opsp');
      const raw = fs.readFileSync(path.join(directory,name+'.opsp'));
      if (raw.length !== release.size || fmt.sha256(raw) !== release.sha256 || JSON.stringify(fmt.unpack(raw).manifest) !== JSON.stringify(manifest)) throw Error('插件包内容与签名不一致');
    }
  } else if (plan.kind === 'themes') {
    if (plan.tag !== `themes-v${plan.revision}${plan.channel === 'beta' ? '-beta' : ''}`) throw Error('主题发布标签无效');
    const catalog = readSigned(plan.channel === 'beta' ? 'themes-catalog-beta.json' : 'themes-catalog.json','plugin-public.pem');
    if (catalog.schemaVersion !== 1 || catalog.kind !== 'theme-catalog' || catalog.channel !== plan.channel || catalog.revision !== plan.revision || !Array.isArray(catalog.themes) || !catalog.themes.length) throw Error('主题目录与发布计划不一致');
    const seenIds = new Set();
    for (const item of catalog.themes) {
      const id = item?.manifest?.id;
      if (!id || seenIds.has(id)) throw Error('主题目录存在重复或无效 ID');
      seenIds.add(id);
    }
    if (plan.selectedThemes !== undefined) {
      if (!Array.isArray(plan.selectedThemes) || !plan.selectedThemes.length) throw Error('主题更新计划的 selectedThemes 列表无效');
      for (const id of plan.selectedThemes) if (!catalog.themes.some(item => item.manifest.id === id)) throw Error(`主题目录缺少计划更新的主题：${id}`);
    }
    for (const release of catalog.themes) {
      if (release.revoked) continue;
      const manifest = themeFmt.manifest(release.manifest), name = `${manifest.id}-${manifest.version}`;
      const expectedAsset = `${name}.ostp`, expectedUrl = `themes/${manifest.id}/versions/${manifest.version}/package.ostp`;
      if (release.asset !== expectedAsset || release.url !== expectedUrl) throw Error(`主题附件路径无效：${name}`);
      const signed = readSigned(name+'.release.json','plugin-public.pem');
      if (
        signed.schemaVersion !== 1 ||
        signed.kind !== 'theme-release' ||
        signed.url !== release.url ||
        signed.asset !== release.asset ||
        signed.previewAsset !== release.previewAsset ||
        signed.size !== release.size ||
        signed.sha256 !== release.sha256 ||
        signed.revoked !== false ||
        JSON.stringify(signed.manifest) !== JSON.stringify(manifest)
      ) throw Error('主题发布签名与目录不一致');
      expected.add(expectedAsset);
      const raw = fs.readFileSync(path.join(directory, expectedAsset));
      const unpacked = themeFmt.unpack(raw);
      if (raw.length !== release.size || themeFmt.sha256(raw) !== release.sha256 || JSON.stringify(unpacked.manifest) !== JSON.stringify(manifest)) throw Error('主题包内容与签名不一致');
      if (manifest.preview) {
        const expectedPreview = themeFmt.previewAssetName(manifest);
        if (release.previewAsset !== expectedPreview) throw Error(`主题预览图附件名无效：${name}`);
        expected.add(expectedPreview);
        const previewBytes = fs.readFileSync(path.join(directory, expectedPreview));
        if (!previewBytes.equals(unpacked.files.get(manifest.preview))) throw Error(`主题预览图与包内文件不一致：${expectedPreview}`);
      } else if (release.previewAsset !== undefined) {
        throw Error(`主题包含未声明的预览图字段：${name}`);
      }
    }
  } else throw Error('发布类型无效');
  for (const name of fs.readdirSync(directory)) {
    const stat = fs.lstatSync(path.join(directory,name));
    if (!expected.has(name) || !stat.isFile() || stat.isSymbolicLink()) throw Error('发布目录包含非预期文件或链接');
  }
  return true;
}
module.exports = { prepareDesktop, prepareServer, preparePlugins, prepareThemes, publish, sign, describe, verifyPrepared };
if (require.main === module) (async () => {
  const [action, input, output, channel] = process.argv.slice(2);
  if (action === 'prepare-desktop') prepareDesktop(path.resolve(input), path.resolve(output), channel || 'stable');
  else if (action === 'prepare-server') prepareServer(path.resolve(input), path.resolve(output), channel || 'stable');
  else if (action === 'prepare-plugins') await preparePlugins(path.resolve(input), output || 'stable', channel || '');
  else if (action === 'prepare-themes') await prepareThemes(path.resolve(input), output || 'stable', channel || '');
  else if (action === 'publish') await publish(path.resolve(input));
  else throw Error('用法：prepare-desktop <双平台产物目录> <新暂存目录> [stable|beta]；prepare-plugins <新暂存目录> [stable|beta] [插件目录名,逗号分隔或 all]；prepare-themes <新暂存目录> [stable|beta] [主题目录名,逗号分隔或 all]；publish <暂存目录>');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
