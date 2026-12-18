// 作者：Lethe；创建日期：2026-12-10。
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createInterface } = require('node:readline/promises');
const { inspectTarget, prepare } = require('./plugin-tools-v2.cjs');
const { createMacBundle } = require('./mac-bundle.cjs');

function selectPlugins(items, requested, choice = '') {
  let selected;
  if (requested !== 'auto') {
    selected = items.filter(item => item.directory === requested);
    if (selected.length !== 1) throw Error(`本地没有找到插件 ${requested}。`);
  } else if (choice === '0') return [];
  else if (!choice || choice.toUpperCase() === 'A') selected = items.filter(item => item.recommended);
  else selected = choice.split(/[,，]/).map(part => {
    if (!/^\d+$/.test(part.trim())) throw Error('请输入有效的插件编号，多个用逗号分隔。');
    const item = items[Number(part.trim()) - 1];
    if (!item) throw Error('插件编号超出范围。');
    return item;
  });
  for (const item of selected) if (['behind', 'error'].includes(item.status)) throw Error(`${item.name}：${item.reason}`);
  return [...new Set(selected.filter(item => item.status !== 'same').map(item => item.directory))];
}

async function deploy([helper, temporary, server, port, user, directory, fingerprint, requested, channel, withdraw]) {
  const connection = ['--host', server, '--port', port, '--user', user, '--directory', directory, '--fingerprint', fingerprint];
  const catalogFile = path.join(temporary, 'target-catalog.json'), comparisonFile = path.join(temporary, 'comparison.json');
  const readCatalog = () => {
    const raw = execFileSync(helper, [...connection, '--plugin-catalog', '--plugin-channel', channel], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], maxBuffer: 8 * 1024 * 1024 });
    fs.writeFileSync(catalogFile, raw);
  };
  console.log(`正在核对 ${server}:${port} 的插件市场，通道 ${channel}…`);
  readCatalog();
  let selected;
  if (withdraw === 'true') selected = [requested];
  else {
    inspectTarget(catalogFile, comparisonFile, channel);
    const { plugins } = JSON.parse(fs.readFileSync(comparisonFile, 'utf8'));
    plugins.forEach((item, i) => console.log(`${i + 1}. ${item.name} · 本地 ${item.localVersion || '未知'} / 服务器 ${item.remoteVersion || '未知'} · ${item.reason}`));
    if (requested !== 'auto') selected = selectPlugins(plugins, requested);
    else if (!plugins.length) selected = [];
    else {
      const input = createInterface({ input: process.stdin, output: process.stdout });
      try {
        while (true) {
          const choice = (await input.question('输入编号（多个用逗号分隔），A 推送全部推荐项（默认），0 取消：')).trim();
          try { selected = selectPlugins(plugins, requested, choice); break; }
          catch (error) { console.error(error.message); }
        }
      } finally { input.close(); }
    }
  }
  if (!selected.length) { console.log('没有选中需要推送的插件，本次未上传。'); return; }
  for (const name of selected) {
    // 每个插件重新读取目标目录，保留其他插件，远端继续核对父目录摘要防止并发覆盖。
    readCatalog();
    const staging = fs.mkdtempSync(path.join(temporary, 'stage-'));
    try {
      await prepare(name, staging, channel, undefined, withdraw === 'true', catalogFile, true);
      const archive = path.join(staging, 'bundle.tar.gz');
      createMacBundle(staging, archive, 'plugin-market');
      execFileSync(helper, [...connection, '--bundle', archive, '--mode', 'plugins', '--cleanup-images=false'], { stdio: ['ignore', 'inherit', 'inherit'] });
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }
  console.log('插件推送完成。请在桌面客户端刷新插件中心，按需下载安装。');
}

module.exports = { selectPlugins, deploy };
if (require.main === module) deploy(process.argv.slice(2)).catch(error => {
  console.error(`插件推送未完成：${error.message}\n已停止后续发布；再次运行会重新比较服务器，跳过已成功的相同版本。`);
  process.exitCode = 1;
});
