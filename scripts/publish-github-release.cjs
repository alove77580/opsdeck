// 作者：Lethe；创建日期：2026-12-18。
// 本地与流水线共用发布入口；先准备验签文件，发布时先上传完整草稿，最后才公开。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fmt = require('./plugin-format-v2.cjs');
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
async function preparePlugins(output, channel = 'stable', pluginFilter = '') {
  if (!['stable', 'beta'].includes(channel)) throw Error('发布通道必须为 stable 或 beta');
  const selectedDirs = String(pluginFilter || '').split(/[\s,，]+/).map(item => item.trim()).filter(Boolean);
  const uniqueDirs = [...new Set(selectedDirs)];
  if (uniqueDirs.length > 0 && channel !== 'beta') throw Error('指定插件子集仅支持 beta 通道，避免从稳定版目录意外移除已有插件');
  for (const name of uniqueDirs) {
    if (!/^[a-z][a-z0-9.-]{0,99}$/.test(name) || !fs.existsSync(path.join(root, 'plugins-v2', name, 'plugin.json'))) {
      throw Error(`指定的插件目录无效或不存在：${name}`);
    }
  }
  const privateKey = key('plugin');
  const tools = require('./plugin-tools-v2.cjs');
  const target = safeDirectory(output), plugins = [];
  // 未指定子集时发布完整目录及全部包；仅 beta 通道允许定向发布指定插件。
  const candidates = uniqueDirs.length > 0
    ? uniqueDirs.sort((a, b) => a.localeCompare(b))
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
  }
  if (!plugins.length) throw Error('未找到可发布的独立插件');
  const revision = Date.now(), tag = `plugins-v${revision}${channel === 'beta' ? '-beta' : ''}`;
  const catalog = { schemaVersion: 1, revision, channel, publishedAt: new Date().toISOString(), plugins };
  write(target, channel === 'beta' ? 'catalog-v2-beta.json' : 'catalog-v2.json', sign(catalog, privateKey));
  const plan = { kind: 'plugins', tag, channel, repository: repo, revision, ...(uniqueDirs.length > 0 ? { onlyPlugins: plugins.map(item => item.manifest.id) } : {}) };
  write(target, 'release-plan.json', plan);
  console.log(`已准备 ${plugins.length} 个签名开源插件${uniqueDirs.length > 0 ? `（beta 定向：${uniqueDirs.join(', ')}）` : ''}：${target}`);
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
      const allowSubset = plan.channel === 'beta' && Array.isArray(plan.onlyPlugins) && plan.onlyPlugins.length > 0;
      for (const item of old.plugins) {
        const updated = next.plugins.find(entry => entry.manifest.id === item.manifest.id);
        if (!updated) {
          if (allowSubset) continue;
          throw Error(`插件 ${item.manifest.id} 存在撤回、降级或同版本替换冲突，请增加版本或明确处理撤回目录`);
        }
        if (item.revoked && !updated.revoked || fmt.compareVersion(updated.manifest.version,item.manifest.version) < 0 || updated.manifest.version === item.manifest.version && updated.sha256 !== item.sha256) throw Error(`插件 ${item.manifest.id} 存在撤回、降级或同版本替换冲突，请增加版本或明确处理撤回目录`);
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
    : plan.kind === 'plugins' && Array.isArray(plan.onlyPlugins) && plan.onlyPlugins.length > 0
      ? `测试版通道定向发布签名插件：${plan.onlyPlugins.join('、')}。`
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
    if (plan.onlyPlugins !== undefined) {
      if (plan.channel !== 'beta' || !Array.isArray(plan.onlyPlugins) || !plan.onlyPlugins.length) throw Error('定向插件发布仅支持 beta 通道且列表不能为空');
      const expectedIds = [...new Set(plan.onlyPlugins)].sort().join(',');
      const actualIds = catalog.plugins.map(item => item.manifest.id).sort().join(',');
      if (expectedIds !== actualIds) throw Error('插件目录与定向发布计划不一致');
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
  } else throw Error('发布类型无效');
  for (const name of fs.readdirSync(directory)) {
    const stat = fs.lstatSync(path.join(directory,name));
    if (!expected.has(name) || !stat.isFile() || stat.isSymbolicLink()) throw Error('发布目录包含非预期文件或链接');
  }
  return true;
}
module.exports = { prepareDesktop, prepareServer, preparePlugins, publish, sign, describe, verifyPrepared };
if (require.main === module) (async () => {
  const [action, input, output, channel] = process.argv.slice(2);
  if (action === 'prepare-desktop') prepareDesktop(path.resolve(input), path.resolve(output), channel || 'stable');
  else if (action === 'prepare-server') prepareServer(path.resolve(input), path.resolve(output), channel || 'stable');
  else if (action === 'prepare-plugins') await preparePlugins(path.resolve(input), output || 'stable', channel || '');
  else if (action === 'publish') await publish(path.resolve(input));
  else throw Error('用法：prepare-desktop <双平台产物目录> <新暂存目录> [stable|beta]；prepare-plugins <新暂存目录> [stable|beta] [仅beta:插件目录名,逗号分隔]；publish <暂存目录>');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
