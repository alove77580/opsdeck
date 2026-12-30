// 作者：Lethe；创建日期：2026-12-30。
// 验证运维小工具箱插件的 Cron 解析、Docker run 转 Compose、UTF-8 Base64/JWT、时间戳、CIDR、正则与密钥生成。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  base64ToUtf8,
  calculateCidr,
  decodeJwt,
  dockerRunToCompose,
  formatDurationGap,
  generateSecret,
  isIpInCidr,
  parseCron,
  parseTimestampInput,
  testRegex,
  utf8ToBase64,
} from '../plugins-v2/ops-toolbox/src/engine.ts'

test('parseCron 支持 5/6 位标准表达式并安全终止不可能的日期组合', () => {
  const base = new Date('2026-12-30T00:00:00Z')
  const res5 = parseCron('0 2 * * *', { count: 3, timeZone: 'UTC', baseTime: base })
  assert.equal(res5.fields, 5)
  assert.equal(res5.nextRuns.length, 3)
  assert.equal(res5.nextRuns[0].iso, '2026-12-30T02:00:00.000Z')
  assert.equal(res5.nextRuns[1].iso, '2026-12-31T02:00:00.000Z')

  const res6 = parseCron('*/30 * * * * *', { count: 2, timeZone: 'UTC', baseTime: base })
  assert.equal(res6.fields, 6)
  assert.equal(res6.nextRuns[0].iso, '2026-12-30T00:00:30.000Z')
  assert.equal(res6.nextRuns[1].iso, '2026-12-30T00:01:00.000Z')

  const impossible = parseCron('0 0 31 2 *', { count: 3, timeZone: 'UTC', baseTime: base })
  assert.equal(impossible.nextRuns.length, 0)
  assert.throws(() => parseCron('0 0 * *'), /5 位/)
})

test('dockerRunToCompose 正确解析多行续行、引号环境变量与未知参数告警', () => {
  const cmd = `sudo docker run -d --name "ops-api" --restart=unless-stopped \\
    -p 127.0.0.1:8080:8080 \\
    -e "APP_MSG=hello world" \\
    -v ./data:/app/data \\
    --network web --unknown-flag nginx:1.27-alpine nginx -g "daemon off;"`
  const out = dockerRunToCompose(cmd)
  assert.equal(out.serviceName, 'ops-api')
  assert.equal(out.image, 'nginx:1.27-alpine')
  assert.match(out.yaml, /container_name: ops-api/)
  assert.match(out.yaml, /restart: unless-stopped/)
  assert.match(out.yaml, /APP_MSG: "hello world"/)
  assert.match(out.yaml, /external: true/)
  assert.ok(out.warnings.some(w => w.includes('--unknown-flag')))
  assert.throws(() => dockerRunToCompose('echo hello'), /docker run/)
})

test('Base64UTF-8 与 JWT 本地解码兼容中文和过期判断', () => {
  const text = '云舵 OpsDeck 🚀'
  const b64 = utf8ToBase64(text)
  assert.equal(base64ToUtf8(b64), text)
  const b64url = utf8ToBase64(text, true)
  assert.ok(!/[+/=]/.test(b64url))
  assert.equal(base64ToUtf8(b64url), text)

  const header = utf8ToBase64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), true)
  const payload = utf8ToBase64(JSON.stringify({ sub: 'u1', exp: Math.floor(Date.now() / 1000) - 60 }), true)
  const decoded = decodeJwt(`Bearer ${header}.${payload}.sig`)
  assert.equal(decoded.header.alg, 'HS256')
  assert.equal(decoded.payload.sub, 'u1')
  assert.equal(decoded.claims[0].status, 'danger')
})

test('时间戳与 CIDR 子网计算处理边界条件', () => {
  const sec = parseTimestampInput('1700000000')
  assert.equal(sec.unit, 's')
  assert.equal(sec.seconds, 1700000000)
  const ms = parseTimestampInput('1700000000123')
  assert.equal(ms.unit, 'ms')
  assert.equal(ms.ms, 1700000000123)
  assert.match(formatDurationGap('1700000000', '1700086400'), /1 天 0 小时 0 分 0 秒/)

  const c24 = calculateCidr('192.168.10.42/24')
  assert.equal(c24.network, '192.168.10.0')
  assert.equal(c24.broadcast, '192.168.10.255')
  assert.equal(c24.usableHosts, 254)
  assert.equal(isIpInCidr('192.168.10.200', '192.168.10.0/24'), true)
  assert.equal(isIpInCidr('192.168.11.1', '192.168.10.0/24'), false)

  assert.equal(calculateCidr('10.0.0.1/32').usableHosts, 1)
  assert.equal(calculateCidr('10.0.0.0/31').usableHosts, 2)
  assert.equal(calculateCidr('0.0.0.0/0').totalAddresses, 4294967296)
  assert.throws(() => calculateCidr('192.168.1.300/24'), /八位段无效/)
})

test('正则测试避免空匹配死循环且安全密钥生成符合格式与长度', () => {
  const emptySafe = testRegex('a*', 'g', 'aba')
  assert.ok(emptySafe.matches.length > 0)
  const ipRes = testRegex('\\b(?:\\d{1,3}\\.){3}\\d{1,3}\\b', 'g', 'a 10.0.0.1 b 10.0.0.2')
  assert.equal(ipRes.matches.length, 2)
  assert.deepEqual(ipRes.matches.map(m => m.text), ['10.0.0.1', '10.0.0.2'])

  const pwd = generateSecret({ mode: 'password', length: 32, excludeAmbiguous: true })
  assert.equal(pwd.length, 32)
  assert.ok(!/[0O1lI]/.test(pwd))
  assert.match(generateSecret({ mode: 'hex', length: 32 }), /^[0-9a-f]{32}$/)
  assert.match(generateSecret({ mode: 'base64url', length: 24 }), /^[A-Za-z0-9_-]{24}$/)
  assert.match(generateSecret({ mode: 'uuid' }), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})
