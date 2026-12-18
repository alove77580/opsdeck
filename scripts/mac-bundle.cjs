// 作者：Lethe；创建日期：2026-12-10。
// 使用系统 tar，禁止将 Finder 扩展属性转换成 AppleDouble 文件。
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function createMacBundle(staging, archive, contentDirectory = 'desktop-updates') {
  if (!['desktop-updates', 'plugin-market'].includes(contentDirectory)) throw Error('部署内容目录无效。');
  const expected = new Set();
  function visit(name) {
    const stat = fs.lstatSync(path.join(staging, name));
    if ((!stat.isFile() && !stat.isDirectory()) || name.split('/').some(part => part.startsWith('._') || part === '.DS_Store')) {
      throw Error(`部署目录含不允许的文件或类型：${name}`);
    }
    expected.add(name);
    if (stat.isDirectory()) for (const child of fs.readdirSync(path.join(staging, name))) visit(`${name}/${child}`);
  }
  if (!fs.statSync(path.join(staging, 'bundle.json')).isFile() || !fs.statSync(path.join(staging, contentDirectory)).isDirectory()) throw Error('部署目录结构不完整。');
  visit('bundle.json');
  visit(contentDirectory);
  function tar(args) {
    const result = spawnSync('/usr/bin/tar', args, { encoding: 'utf8', env: { ...process.env, COPYFILE_DISABLE: '1' } });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error(`部署包 tar 校验失败：${result.stderr}`);
    return result.stdout;
  }
  tar(['-czf', archive, '--no-mac-metadata', '--no-xattrs', '-C', staging, 'bundle.json', contentDirectory]);
  // 逐项核对归档，发现额外元数据、重复或缺失条目时禁止覆盖上次可用包。
  for (const entry of tar(['-tzf', archive]).trim().split('\n')) {
    const name = entry.replace(/\/$/, '');
    if (!expected.delete(name)) throw Error(`部署包出现多余或重复条目：${name}`);
  }
  if (expected.size) throw Error('部署包缺少文件。');
}

module.exports = { createMacBundle };
