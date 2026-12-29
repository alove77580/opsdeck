// 作者：Lethe；创建日期：2026-12-26。
// 验证 Nginx 管理器插件的站点归并、重复保存幂等、main 配置只读保护、Windows 路径匹配与 hosts 原地替换逻辑。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  blocks,
  invoke,
  lookupHostsIp,
  renderSite,
  replaceSiteBlock,
  samePath,
  scanSites,
  updateHostsContent
} from '../plugins-v2/nginx-manager/src/engine.ts'

test('scanSites 将配对的 HTTP 80 跳转块归并到 HTTPS 站点且保留独立跳转块', () => {
  const conf = `# 作者：Lethe
map $http_upgrade $www15_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 127.0.0.1:80;
    server_name www.15.com;
    return 301 https://www.15.com$request_uri;
}

server {
    listen 443 ssl;
    server_name www.15.com;
    ssl_certificate D:/nginx/conf/ssl/www.15.com.crt;
    ssl_certificate_key D:/nginx/conf/ssl/www.15.com.key;
    location / {
        proxy_pass http://127.0.0.1:3000;
    }
}

server {
    listen 80;
    server_name only-redirect.test;
    return 301 https://only-redirect.test$request_uri;
}
`
  const sites = scanSites(conf, 'D:\\nginx\\conf\\www.15.com.conf', 'www.15.com.conf')
  assert.equal(sites.length, 2)
  assert.equal(sites[0].file, 'D:/nginx/conf/www.15.com.conf')
  assert.equal(sites[0].domains, 'www.15.com')
  assert.equal(sites[0].tls, true)
  assert.equal(sites[0].redirect, true)
  assert.equal(sites[0].blockIndex, 1)
  assert.deepEqual(sites[0].redirectBlockIndices, [0])
  assert.equal(sites[1].domains, 'only-redirect.test')
  assert.equal(sites[1].port, 80)
})

test('replaceSiteBlock 在启用 HTTPS + 301 跳转时重复保存保持幂等并自愈多余跳转块', () => {
  const initial = `map $http_upgrade $u {
    default upgrade;
    ''      close;
}

server {
    listen 127.0.0.1:80;
    server_name www.15.com;
    return 301 https://www.15.com$request_uri;
}

server {
    listen 127.0.0.1:80;
    server_name www.15.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    server_name www.15.com;
    ssl_certificate D:/nginx/conf/ssl/www.15.com.crt;
    ssl_certificate_key D:/nginx/conf/ssl/www.15.com.key;
    location / {
        proxy_pass http://127.0.0.1:3000;
    }
}
`
  const site = {
    domains: 'www.15.com',
    bind: '127.0.0.1',
    port: 443,
    tls: true,
    certificate: 'D:/nginx/conf/ssl/www.15.com.crt',
    key: 'D:/nginx/conf/ssl/www.15.com.key',
    redirect: true,
    root: '',
    index: 'index.html index.htm',
    routes: [{ path: '/', proxyPass: 'http://127.0.0.1:3000', root: '', websocket: true }],
    blockIndex: 2
  }
  const rendered = renderSite(site)
  const first = replaceSiteBlock(initial, site, rendered)
  assert.equal(blocks(first.after, 'server').length, 2)
  assert.equal(first.savedBlockIndex, 1)
  assert.ok(first.after.includes('map $http_upgrade $u'))
  assert.equal((first.after.match(/# 由云舵本地 Nginx 管理器生成/g) || []).length, 1)

  const secondSite = { ...site, blockIndex: first.savedBlockIndex }
  const second = replaceSiteBlock(first.after, secondSite, rendered)
  assert.equal(second.after, first.after)
  assert.equal(blocks(second.after, 'server').length, 2)
  assert.equal(scanSites(second.after, 'D:/nginx/conf/www.15.com.conf', 'www.15.com.conf').length, 1)

  const noRedirectSite = { ...secondSite, redirect: false }
  const removed = replaceSiteBlock(second.after, noRedirectSite, renderSite(noRedirectSite))
  assert.equal(blocks(removed.after, 'server').length, 1)
  assert.equal(removed.savedBlockIndex, 0)
  assert.equal(scanSites(removed.after, 'D:/nginx/conf/www.15.com.conf', 'www.15.com.conf')[0].redirect, false)
})

test('updateHostsContent 与 lookupHostsIp 支持原地替换、去重、BOM/CRLF 保留、改名清理与删除', () => {
  const bomHosts = '\uFEFF# 开发用\r\n\r\n127.0.0.1 localhost\r\n10.0.0.10 www.16.com\r\n127.0.0.1 www.16.com # opsdeck-nginx:www.16.com\r\n192.168.1.20 keep.test www.15.com # keep\r\n'
  assert.equal(lookupHostsIp(bomHosts, 'www.16.com'), '10.0.0.10')
  assert.equal(lookupHostsIp(bomHosts, 'www.15.com'), '192.168.1.20')

  const updated = updateHostsContent(bomHosts, 'www.16.com', '127.0.0.1')
  assert.equal(updated.changed, true)
  assert.ok(updated.content.startsWith('\uFEFF# 开发用\r\n'))
  assert.ok(updated.content.includes('\r\n127.0.0.1 www.16.com # opsdeck-nginx:www.16.com\r\n'))
  assert.equal((updated.content.match(/www\.16\.com/g) || []).length, 2) // 域名自身 + 标记各一次，无重复行
  assert.equal(lookupHostsIp(updated.content, 'www.16.com'), '127.0.0.1')

  // 再次写入相同内容应识别为无变更
  const unchanged = updateHostsContent(updated.content, 'www.16.com', '127.0.0.1')
  assert.equal(unchanged.changed, false)

  // 多域名同行仅拆分目标域名并原地插入
  const multi = updateHostsContent(updated.content, 'www.15.com', '127.0.0.1')
  assert.ok(multi.content.includes('192.168.1.20 keep.test # keep\r\n127.0.0.1 www.15.com # opsdeck-nginx:www.15.com\r\n'))

  // 改名时清理旧域名的托管标记行
  const renamed = updateHostsContent(multi.content, 'www.15-new.com', '127.0.0.1', false, 'www.15.com')
  assert.ok(!renamed.content.includes('# opsdeck-nginx:www.15.com'))
  assert.ok(renamed.content.includes('127.0.0.1 www.15-new.com # opsdeck-nginx:www.15-new.com'))

  // 删除仅移除对应托管标记行
  const deleted = updateHostsContent(renamed.content, 'www.16.com', '127.0.0.1', true)
  assert.ok(!deleted.content.includes('www.16.com'))
  assert.ok(deleted.content.includes('127.0.0.1 www.15-new.com # opsdeck-nginx:www.15-new.com'))
})

test('samePath 在 Windows 下忽略斜杠方向与大小写', () => {
  assert.equal(samePath('D:\\nginx\\conf\\conf.d\\a.conf', 'd:/nginx/conf/conf.d/a.conf', 'windows'), true)
  assert.equal(samePath('/etc/nginx/conf.d/A.conf', '/etc/nginx/conf.d/a.conf', 'linux'), false)
})

test('invoke 拦截 nginx.conf 主配置表单保存并在 hosts 失败时返回独立错误且清理备份', async () => {
  const files = new Map([
    ['D:/nginx/conf/nginx.conf', 'http {\n    server {\n        listen 443 ssl;\n        server_name www.17.com;\n        location / { proxy_pass http://127.0.0.1:3000; }\n    }\n}\n'],
    ['C:/Windows/System32/drivers/etc/hosts', '\uFEFF10.0.0.10 www.16.com\r\n']
  ])
  const storage = new Map([
    ['config', { nginxDir: 'D:/nginx' }],
    ['legacy-backups-imported', true]
  ])
  let failHosts = true
  const norm = p => String(p).replace(/\\/g, '/').replace(/\/+/g, '/')
  globalThis.window = {
    opsdeckPlugin: {
      storage: {
        get: async k => storage.get(k) ?? null,
        set: async (k, v) => { storage.set(k, v) },
        legacy: async () => null
      },
      localSystem: {
        paths: async () => ({ platform: 'windows', data: 'C:/data/nginx', legacyData: 'C:/legacy/nginx', systemRoot: 'C:/Windows' }),
        mkdir: async () => null,
        stat: async ({ path }) => ({ exists: files.has(norm(path)), file: files.has(norm(path)), directory: false }),
        read: async ({ path }) => {
          const key = norm(path)
          if (!files.has(key)) throw Error('missing: ' + key)
          return { content: files.get(key) }
        },
        write: async ({ path, content, elevate }) => {
          const key = norm(path)
          if (key === 'C:/Windows/System32/drivers/etc/hosts') {
            assert.equal(elevate, true)
            if (failHosts) throw Error('已取消管理员授权，本机 hosts 未修改')
            files.set(key, content)
            return { elevated: true }
          }
          files.set(key, content)
          return null
        },
        remove: async ({ path }) => { files.delete(norm(path)); return null },
        list: async ({ path }) => {
          const base = norm(path).replace(/\/$/, '') + '/'
          const out = []
          for (const key of files.keys()) {
            if (!key.startsWith(base)) continue
            const rest = key.slice(base.length)
            if (!rest || rest.includes('/')) continue
            out.push({ name: rest, path: key.replace(/\//g, '\\'), file: true, directory: false })
          }
          return out
        },
        exec: async () => ({ code: 0, stdout: 'nginx: the configuration file test is successful', stderr: '' })
      }
    }
  }

  await assert.rejects(
    invoke('save-site', {
      site: {
        file: 'D:/nginx/conf/nginx.conf',
        managed: false,
        domains: 'www.17.com',
        bind: '127.0.0.1',
        port: 80,
        tls: false,
        routes: [{ path: '/', proxyPass: 'http://127.0.0.1:3000', root: '', websocket: false }]
      }
    }),
    /主配置 nginx\.conf 中的站点不支持从可视化表单直接保存/
  )
  assert.equal(files.has('D:/nginx/conf/conf.d/www.17.com.conf'), false)

  // 新建站点 + hosts 取消授权：配置成功但 hostsResult.ok === false，且未残留 hosts 备份
  const res1 = await invoke('save-site', {
    site: {
      file: '',
      managed: true,
      domains: 'www.16.com',
      bind: '127.0.0.1',
      port: 80,
      tls: false,
      routes: [{ path: '/', proxyPass: 'http://127.0.0.1:8080', root: '', websocket: true }]
    },
    applyAction: 'save',
    syncHosts: true,
    hostsIp: '127.0.0.1'
  })
  assert.equal(res1.savedPath, 'D:/nginx/conf/conf.d/www.16.com.conf')
  assert.equal(res1.savedBlockIndex, 0)
  assert.equal(res1.hostsResult.ok, false)
  assert.match(res1.hostsResult.message, /已取消管理员授权/)
  assert.ok(!res1.output.includes('hosts 提示'))
  const hostsBackupsAfterFail = [...files.keys()].filter(k => k.includes('hosts.bak'))
  assert.equal(hostsBackupsAfterFail.length, 0)
  assert.ok(res1.sites.some(s => samePath(s.file, res1.savedPath, 'windows')))

  // 提权写入成功：hosts 原地替换为 127.0.0.1 并提示已通过管理员授权
  failHosts = false
  const res2 = await invoke('save-site', {
    site: {
      file: 'D:\\nginx\\conf\\conf.d\\www.16.com.conf',
      managed: true,
      blockIndex: 0,
      domains: 'www.16.com',
      bind: '127.0.0.1',
      port: 80,
      tls: false,
      routes: [{ path: '/', proxyPass: 'http://127.0.0.1:8080', root: '', websocket: true }]
    },
    applyAction: 'save',
    syncHosts: true,
    hostsIp: '127.0.0.1'
  })
  assert.equal(res2.hostsResult.ok, true)
  assert.equal(res2.hostsResult.status, 'elevated')
  assert.equal(files.get('C:/Windows/System32/drivers/etc/hosts'), '\uFEFF127.0.0.1 www.16.com # opsdeck-nginx:www.16.com\r\n')
})
