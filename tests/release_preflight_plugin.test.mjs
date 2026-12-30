// 作者：Lethe；创建日期：2026-12-30。
// 验证发布前体检器插件的多格式识别、高危规则检出、自动脱敏与报告导出。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEMO_SAMPLES,
  buildMarkdownReport,
  detectKind,
  maskSecretValue,
  redactText,
  runPreflight,
} from '../plugins-v2/release-preflight/src/engine.ts'

test('detectKind 能按文件名和内容准确识别四类格式', () => {
  assert.equal(detectKind('SELECT 1;', 'release.sql'), 'sql')
  assert.equal(detectKind('FROM node:22-alpine\nWORKDIR /app', 'Dockerfile.prod'), 'dockerfile')
  assert.equal(detectKind('services:\n  web:\n    image: nginx:1.27\n', 'docker-compose.yml'), 'compose')
  assert.equal(detectKind('APP_ENV=prod\nDB_PASSWORD=secret', '.env'), 'env')
  assert.equal(detectKind(DEMO_SAMPLES.sql.content), 'sql')
  assert.equal(detectKind(DEMO_SAMPLES.compose.content), 'compose')
  assert.equal(detectKind(DEMO_SAMPLES.dockerfile.content), 'dockerfile')
  assert.equal(detectKind(DEMO_SAMPLES.env.content), 'env')
})

test('SQL 体检拦截无条件 DELETE/UPDATE、恒真条件与 DROP，且不误报字符串内分号和注释', () => {
  const safeSql = `-- DROP TABLE commented_out;
UPDATE orders SET note = 'DELETE FROM fake; ok' WHERE id = 42;
DELETE FROM order_items WHERE order_id = 42;
CREATE TABLE IF NOT EXISTS events (id bigint PRIMARY KEY);
`
  const safeRes = runPreflight({ content: safeSql, kind: 'sql' })
  assert.equal(safeRes.summary.critical, 0)
  assert.equal(safeRes.summary.verdict, 'pass')

  const badRes = runPreflight({ content: DEMO_SAMPLES.sql.content, kind: 'sql' })
  const ruleIds = new Set(badRes.findings.map(f => f.ruleId))
  assert.equal(badRes.summary.verdict, 'block')
  assert.ok(ruleIds.has('SQL-001'))
  assert.ok(ruleIds.has('SQL-002'))
  assert.ok(ruleIds.has('SQL-003'))
  assert.ok(ruleIds.has('SQL-004'))
  assert.ok(ruleIds.has('SQL-005'))
  assert.ok(ruleIds.has('SQL-006'))
  assert.ok(ruleIds.has('SQL-007'))
})

test('Compose 体检拦截特权模式、docker.sock、明文密钥与敏感端口并放行占位符', () => {
  const res = runPreflight({ content: DEMO_SAMPLES.compose.content, kind: 'compose' })
  const ruleIds = new Set(res.findings.map(f => f.ruleId))
  assert.equal(res.summary.verdict, 'block')
  assert.ok(ruleIds.has('CMP-001'))
  assert.ok(ruleIds.has('CMP-002'))
  assert.ok(ruleIds.has('CMP-003'))
  assert.ok(ruleIds.has('CMP-004'))
  assert.ok(ruleIds.has('CMP-005'))
  assert.ok(ruleIds.has('CMP-006'))
  // 确认未将占位符 ${APP_TOKEN} 误报为明文密钥，且输出中不包含明文密码。
  assert.ok(!res.findings.some(f => f.title.includes('APP_TOKEN')))
  const report = buildMarkdownReport(res, 'prod-compose')
  assert.ok(!report.includes('ProdPassword_2026!'))
})

test('Dockerfile 与 ENV 体检识别高危配置且报告彻底脱敏', () => {
  const dkr = runPreflight({ content: DEMO_SAMPLES.dockerfile.content, kind: 'dockerfile' })
  const dkrRules = new Set(dkr.findings.map(f => f.ruleId))
  assert.ok(dkrRules.has('DKR-001'))
  assert.ok(dkrRules.has('DKR-002'))
  assert.ok(dkrRules.has('DKR-003'))
  assert.ok(dkrRules.has('DKR-004'))
  assert.ok(dkrRules.has('DKR-006'))
  assert.ok(!buildMarkdownReport(dkr).includes('super_hardcoded_secret_8899'))

  const env = runPreflight({
    content: `${DEMO_SAMPLES.env.content}\nTLS_INSECURE=true\n`,
    kind: 'env',
  })
  const envRules = new Set(env.findings.map(f => f.ruleId))
  assert.ok(envRules.has('ENV-001'))
  assert.ok(envRules.has('ENV-002'))
  assert.ok(envRules.has('ENV-003'))
  assert.ok(envRules.has('ENV-004'))
  assert.ok(envRules.has('ENV-005'))
  assert.ok(env.findings.some(f => f.title.includes('TLS_INSECURE')))
  const envReport = buildMarkdownReport(env)
  assert.ok(!envReport.includes('sk-1234567890abcdefghijklmnop'))
  assert.ok(!envReport.includes('another_override'))
})

test('忽略单条规则可重新计算得分与结论，脱敏函数保留占位符', () => {
  assert.equal(maskSecretValue('${DB_PASS}'), '${DB_PASS}')
  assert.equal(maskSecretValue('short'), 'sh****rt')
  assert.equal(maskSecretValue('1234'), '****')
  assert.ok(!redactText('TOKEN=super_secret_token_value').includes('super_secret_token_value'))

  const base = runPreflight({ content: 'FROM node:latest\nUSER app\nHEALTHCHECK CMD true\n', kind: 'dockerfile' })
  assert.equal(base.summary.verdict, 'block')
  const waived = runPreflight({
    content: 'FROM node:latest\nUSER app\nHEALTHCHECK CMD true\n',
    kind: 'dockerfile',
    ignoredIds: ['rule:DKR-001'],
  })
  assert.equal(waived.summary.critical, 0)
  assert.equal(waived.summary.ignored, 1)
  assert.equal(waived.summary.score, 100)
  assert.equal(waived.summary.verdict, 'pass')
})
