// 作者：Lethe；创建日期：2026-12-11。
// 新插件默认使用静态包，只声明实际用到的宿主能力。
const fs = require('node:fs');
const path = require('node:path');
const fmt = require('./plugin-format-v2.cjs');
module.exports = name => {
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name) || name.length > 40) throw Error('插件目录名无效');
  const dir = path.resolve(__dirname, '../plugins-v2', name);
  if (fs.existsSync(dir)) throw Error('插件目录已存在');
  fs.mkdirSync(path.join(dir, 'ui'), { recursive: true });
  fmt.writeJSON(path.join(dir, 'plugin.json'), {
    id: `cn.opsdeck.${name}`, name, author: 'Lethe', description: '请填写插件介绍', version: '1.0.0', apiVersion: 2, dataVersion: 1,
    engines: { min: '0.2.5', maxExclusive: '1.0.0' }, platforms: ['win32', 'darwin', 'linux'], architectures: ['x64', 'arm64'], permissions: ['windows', 'storage'], files: ['ui'],
    contributes: { windows: [{ id: 'main', title: name, page: 'ui/index.html', width: 900, height: 640, commands: [] }], commands: [] }
  });
  fs.writeFileSync(path.join(dir, 'ui/index.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><title>云舵插件</title></head><body><h1>云舵独立插件</h1><p>使用 window.opsdeckPlugin 调用已声明的宿主能力。</p><button id="close">关闭窗口</button><script src="main.js"></script></body></html>');
  const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  fs.writeFileSync(path.join(dir, 'ui/main.js'), `// 作者：Lethe；创建日期：${date}。\ndocument.getElementById('close').onclick = () => window.opsdeckPlugin.window.control('close');\n`);
  console.log(`已创建独立插件：${dir}`);
};
