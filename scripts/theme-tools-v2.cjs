// 作者：Lethe；创建日期：2026-12-31。
// 主题扩展包本地校验、打包与密钥一致性检查工具。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const fmt = require('./theme-format-v2.cjs');

const root = path.resolve(__dirname, '..');
const themesRoot = path.join(root, 'themes-v2');

function keys(project = root) {
  const privateFile = path.join(project, '.local/plugin-signing/private.pem');
  const publicFile = path.join(project, 'scripts/plugin-public.pem');
  if (!fs.existsSync(privateFile)) {
    throw Error('缺少主题/插件复用签名私钥，请配置 OPSDECK_PLUGIN_SIGNING_KEY 或恢复 .local/plugin-signing/private.pem，禁止更换 scripts/plugin-public.pem');
  }
  if (!fs.existsSync(publicFile)) {
    throw Error('缺少 scripts/plugin-public.pem 公钥文件');
  }
  const privateKey = fs.readFileSync(privateFile);
  const publicKey = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
  if (crypto.createPublicKey(fs.readFileSync(publicFile)).export({ type: 'spki', format: 'pem' }) !== publicKey) {
    throw Error('主题/插件复用签名公私钥不匹配');
  }
  return { privateKey, publicKey };
}

function listThemes() {
  if (!fs.existsSync(themesRoot)) return [];
  return fs
    .readdirSync(themesRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(themesRoot, entry.name, 'theme.json')))
    .map(entry => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

function source(name) {
  if (!fmt.ID.test(name)) throw Error(`主题目录名无效：${name}`);
  const directory = path.join(themesRoot, name);
  if (!fs.existsSync(path.join(directory, 'theme.json'))) {
    throw Error(`主题源码目录不存在或缺少 theme.json：${name}`);
  }
  return directory;
}

function build(name) {
  const directory = source(name);
  const raw = fmt.pack(directory);
  const result = fmt.unpack(raw);
  // 校验目录名与清单 id 一致，防止发布路径错位。
  if (result.manifest.id !== name) {
    throw Error(`主题目录名（${name}）与 theme.json id（${result.manifest.id}）不一致`);
  }
  return { raw, manifest: result.manifest, files: result.files, directory };
}

function check(names = []) {
  const targets = names.length > 0 ? names : listThemes();
  if (!targets.length) throw Error('未在 themes-v2/ 下找到任何主题包');
  const results = [];
  for (const name of targets) {
    const pkg = build(name);
    const digest = fmt.sha256(pkg.raw);
    const engines = pkg.manifest.renderEngines.length ? pkg.manifest.renderEngines.join(', ') : '无';
    console.log(
      `主题校验通过：${pkg.manifest.id} ${pkg.manifest.version} [${pkg.manifest.category}]，` +
      `${pkg.raw.length} 字节，${pkg.files.size} 个文件，sha256=${digest.slice(0, 12)}...，renderEngines=[${engines}]`
    );
    results.push({ id: pkg.manifest.id, version: pkg.manifest.version, size: pkg.raw.length, sha256: digest, fileCount: pkg.files.size });
  }
  return results;
}

module.exports = { keys, listThemes, source, build, check };

if (require.main === module) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === 'keys') {
      keys();
      console.log('复用密钥校验通过：scripts/plugin-public.pem 与本地私钥匹配。');
    } else if (command === 'list') {
      for (const name of listThemes()) console.log(name);
    } else if (command === 'check') {
      check(args);
    } else if (command === 'pack') {
      if (!args[0] || !args[1]) throw Error('用法：pack <主题目录名> <输出 .ostp 路径>');
      const pkg = build(args[0]);
      fs.mkdirSync(path.dirname(path.resolve(args[1])), { recursive: true });
      fs.writeFileSync(path.resolve(args[1]), pkg.raw);
      console.log(`已打包主题：${pkg.manifest.id}-${pkg.manifest.version}.ostp（${pkg.raw.length} 字节）`);
    } else if (command === 'unpack-check') {
      if (!args[0]) throw Error('用法：unpack-check <.ostp 路径>');
      const raw = fs.readFileSync(path.resolve(args[0]));
      const result = fmt.unpack(raw);
      console.log(`主题包解包校验通过：${result.manifest.id} ${result.manifest.version}，${result.files.size} 个文件`);
    } else {
      throw Error('使用 list、check [主题名...]、pack <主题名> <输出路径>、unpack-check <.ostp 路径> 或 keys 命令');
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
