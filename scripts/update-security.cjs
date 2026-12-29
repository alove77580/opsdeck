// 作者：Lethe；创建日期：2026-11-10。
const crypto = require('node:crypto');
function compareVersion(a, b) {
  const valid = value => /^\d+\.\d+\.\d+$/.test(value) && value.split('.').every(part => Number.isSafeInteger(Number(part)));
  if (!valid(a) || !valid(b)) throw Error('更新版本格式无效');
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}
function verifyManifest(envelope, publicKey, platform = 'windows', arch = 'x64') {
  if (typeof envelope.payload !== 'string' || envelope.payload.length > 65536 || typeof envelope.signature !== 'string') throw Error('更新清单格式无效');
  const data = Buffer.from(envelope.payload, 'base64');
  if (!crypto.verify(null, data, publicKey, Buffer.from(envelope.signature, 'base64'))) throw Error('更新清单签名验证失败');
  const payload = JSON.parse(data);
  if (payload.channel !== undefined && !['stable', 'beta'].includes(payload.channel)) throw Error('更新清单通道无效');
  if (payload.releaseNotes !== undefined && (typeof payload.releaseNotes !== 'string' || payload.releaseNotes.length > 12000)) throw Error('更新说明格式无效');
  if (payload.releaseUrl !== undefined && (typeof payload.releaseUrl !== 'string' || payload.releaseUrl.length > 512)) throw Error('发布页链接格式无效');
  if (payload.releases !== undefined && (!Array.isArray(payload.releases) || payload.releases.length > 30)) throw Error('结构化更新日志格式无效');
  compareVersion(payload.version, '0.0.0');
  if (payload.schemaVersion !== 1 || payload.platform !== platform || payload.arch !== arch || !Array.isArray(payload.files) || payload.files.length !== 1) throw Error('更新清单平台不匹配');
  const file = payload.files[0];
  const extension = platform === 'windows' ? 'exe' : 'zip';
  const suffix = platform === 'windows' ? 'win-x64' : 'mac-universal';
  if (file.url !== `OpsDeck-${payload.version}-${suffix}.${extension}` || !Number.isSafeInteger(file.size) || file.size <= 0 || Buffer.from(file.sha512 || '', 'base64').length !== 64) throw Error('更新安装包描述无效');
  if (payload.installMode !== undefined && (platform !== 'mac' || payload.installMode !== 'manual')) throw Error('更新安装方式无效');
  if (payload.installMode === 'manual') {
    const dmg = payload.downloads?.[0];
    if (payload.downloads?.length !== 1 || dmg?.url !== `OpsDeck-${payload.version}-mac-universal.dmg` || !Number.isSafeInteger(dmg.size) || dmg.size <= 0 || Buffer.from(dmg.sha512 || '', 'base64').length !== 64) throw Error('内部安装包描述无效');
  }
  return payload;
}
function matchUpdate(info, manifest) {
  const expected = manifest.files[0];
  if (info.packages) throw Error('不允许从更新元数据引入额外安装包');
  const files = manifest.platform === 'mac' ? info.files?.filter(file => file.url.endsWith('.zip')) : info.files;
  if (info.version !== manifest.version || files?.length !== 1 || files[0].url !== expected.url || files[0].sha512 !== expected.sha512 || files[0].size !== expected.size) throw Error('更新器返回的安装包与签名清单不一致');
}
module.exports = { compareVersion, verifyManifest, matchUpdate };
