// 作者：Lethe；创建日期：2026-12-20。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const version = () => JSON.parse(fs.readFileSync(path.join(root, 'release/version.json'), 'utf8')).version;
const assetName = (v, arch) => `OpsDeck-server-${v}-linux-${arch}.tar.gz`;
const catalogue = () => JSON.parse(fs.readFileSync(path.join(root, 'internal/app/changelog/catalog.json'), 'utf8'));
function releaseNotes() {
  if (process.env.SERVER_RELEASE_NOTES) return process.env.SERVER_RELEASE_NOTES;
  const entries = [...catalogue().entries].sort((a, b) => b.date.localeCompare(a.date));
  return entries.filter(item => item.date === entries[0]?.date).map(item => `${item.title}\n${item.description}`).join('\n\n').slice(0, 3500);
}
function checked(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (result.status !== 0) throw Error(`${command} 执行失败`);
}
function pack(arch, output) {
  if (!['amd64', 'arm64'].includes(arch)) throw Error('架构无效');
  const v = version();
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(v)) throw Error('服务端版本格式无效');
  output = path.resolve(output);
  if (!output.startsWith(path.join(root, '.local') + path.sep)) throw Error('产物必须位于 .local 目录');
  fs.mkdirSync(output, { recursive: true });
  const stage = fs.mkdtempSync(path.join(output, '.server-'));
  try {
    checked('go', ['build', '-trimpath', `-ldflags=-s -w -X autoship/internal/app.ServerBuildVersion=${v}`, '-o', path.join(stage, 'autoship'), './cmd/autoship'], { env: { ...process.env, GOFLAGS: '', CGO_ENABLED: '0', GOOS: 'linux', GOARCH: arch } });
    fs.cpSync(path.join(root, 'frontend/dist'), path.join(stage, 'web'), { recursive: true, filter: source => !path.relative(path.join(root, 'frontend/dist'), source).split(path.sep).includes('live2d') });
    fs.writeFileSync(path.join(stage, 'release-version.json'), JSON.stringify({ version: v, edition: 'oss', componentVersions: { frontend: v, backend: v } }) + '\n');
    fs.writeFileSync(path.join(stage, 'changelog.json'), JSON.stringify({ ...catalogue(), version: v, edition: 'oss', mode: 'all', releaseNotes: releaseNotes() }) + '\n');
    const target = path.join(output, assetName(v, arch));
    if (fs.existsSync(target)) throw Error('构建附件已存在，拒绝覆盖');
    checked('tar', ['-czf', target, '-C', stage, 'autoship', 'web', 'release-version.json', 'changelog.json']);
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}
function verify(payload, directory, plan) {
  if (payload.schemaVersion !== 1 || payload.edition !== 'oss' || payload.version !== plan.version || payload.channel !== plan.channel || !['stable', 'beta'].includes(payload.channel) || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(payload.version) || payload.channel === 'stable' && payload.version.includes('-') || typeof payload.releaseNotes !== 'string' || Buffer.byteLength(payload.releaseNotes, 'utf8') > 12000 || payload.assets?.length !== 2) throw Error('私有版签名清单无效');
  for (const arch of ['amd64', 'arm64']) {
    const files = payload.assets.filter(file => file.arch === arch);
    if (files.length !== 1) throw Error('必须提供两个架构');
    const file = files[0];
    if (file.name !== assetName(payload.version, arch) || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > 512 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(file.sha256)) throw Error('附件描述无效');
    const target = path.join(directory, file.name), stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== file.size || crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex') !== file.sha256) throw Error('更新包与签名不一致');
  }
  const tag = `server-v${payload.version}${plan.channel === 'beta' && !payload.version.includes('-') ? '-beta' : ''}`;
  if (plan.tag !== tag) throw Error('服务端发布标签无效');
  return payload;
}
module.exports = { pack, version, assetName, verify, releaseNotes };
if (require.main === module) {
  try { const [action, arch, output] = process.argv.slice(2); if (action === 'pack') pack(arch, output); else throw Error('用法：pack <amd64|arm64> <.local 下的产物目录>'); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
