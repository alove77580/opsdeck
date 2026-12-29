// 作者：Lethe；创建日期：2026-12-10。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const path = require('node:path');
const { selectPlugins } = require('../scripts/mac-plugins.cjs');
const items = [
  { directory: 'nginx-manager', name: 'Nginx', status: 'changed', recommended: true },
  { directory: 'ai-usage', name: 'AI', status: 'same', recommended: false },
  { directory: 'config-diff', name: 'Diff', status: 'behind', reason: '禁止降级', recommended: false },
  { directory: 'old-plugin', name: 'Old', status: 'revoked', recommended: false },
  { directory: 'broken', name: 'Broken', status: 'error', reason: '构建失败', recommended: false }
];
test('默认仅推送推荐项，相同版本跳过，撤回插件必须明确选择', () => {
  assert.deepEqual(selectPlugins(items, 'auto'), ['nginx-manager']);
  assert.deepEqual(selectPlugins(items, 'auto', 'a'), ['nginx-manager']);
  assert.deepEqual(selectPlugins(items, 'auto', '0'), []);
  assert.deepEqual(selectPlugins(items, 'ai-usage'), []);
  assert.deepEqual(selectPlugins(items, 'old-plugin'), ['old-plugin']);
  assert.deepEqual(selectPlugins(items, 'auto', '1，4,1'), ['nginx-manager', 'old-plugin']);
});
test('显式选择也不能发布落后版本或构建失败的插件，错误编号不扩大范围', () => {
  assert.throws(() => selectPlugins(items, 'config-diff'), /禁止降级/);
  assert.throws(() => selectPlugins(items, 'auto', '1,5'), /构建失败/);
  assert.throws(() => selectPlugins(items, 'missing'), /没有找到/);
  for (const choice of ['-1', '6', '1x', '1,', '1.5']) assert.throws(() => selectPlugins(items, 'auto', choice));
});
test('Mac 推送计划和帮助不准备工具或连接服务器，错误参数在联网前拒绝', { skip: process.platform !== 'darwin' }, () => {
  const script = path.resolve(__dirname, '../scripts/deploy-plugins-mac.sh');
  const plan = execFileSync('/bin/bash', [script, '--plan', '--plugin', 'nginx-manager', '--channel', 'beta'], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
  assert.match(plan, /插件：nginx-manager；通道：beta/);
  assert.match(plan, /没有下载工具、构建、读取密码或连接服务器/);
  assert.match(execFileSync('/bin/bash', [script, '--help'], { encoding: 'utf8' }), /--plugin/);
  for (const args of [['--port', '0'], ['--port', '65536'], ['--channel', 'other'], ['--plugin', '../other'], ['--withdraw'], ['--host']]) {
    const result = spawnSync('/bin/bash', [script, '--plan', ...args], { encoding: 'utf8' });
    assert.notEqual(result.status, 0, args.join(' '));
  }
});
