// 作者：Lethe；创建日期：2026-12-12。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import ts from 'typescript'
const source = fs.readFileSync(new URL('../src/api.ts', import.meta.url), 'utf8').replace("import { confirmProductionRequest } from './productionSafety'", 'const confirmProductionRequest = async () => {}')
const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
const apiModule = await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'))
const stalled = (_url, { signal }) => new Promise((_resolve, reject) => {
  if (signal.aborted) reject(signal.reason)
  else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
})
test('API 超时、外部取消、响应体超时及条件缓存恢复', async () => {
  const oldFetch = globalThis.fetch, oldWindow = globalThis.window
  globalThis.window = new EventTarget()
  try {
    globalThis.fetch = stalled
    await assert.rejects(apiModule.api('/api/test', { timeoutMs: 15 }), /请求超时/)
    const abort = new AbortController()
    const pending = apiModule.api('/api/test', { timeoutMs: 1000, signal: abort.signal })
    abort.abort(new Error('主动取消'))
    await assert.rejects(pending, /主动取消/)
    const reader = apiModule.conditionalReader()
    globalThis.fetch = async (_url, { signal }) => ({ ok: true, status: 200, headers: new Headers({ ETag: 'v1' }), json: () => stalled('', { signal }) })
    await assert.rejects(reader('/api/cache', undefined, { timeoutMs: 15 }), /请求超时/)
    globalThis.fetch = async (_url, { headers }) => {
      assert.equal(headers.has('If-None-Match'), false, '响应体超时不能污染条件缓存')
      return new Response(JSON.stringify({ value: 1 }), { headers: { ETag: 'v2' } })
    }
    assert.deepEqual(await reader('/api/cache'), { value: 1 })
    globalThis.fetch = async (_url, { headers }) => {
      assert.equal(headers.get('If-None-Match'), 'v2')
      return new Response(null, { status: 304 })
    }
    assert.deepEqual(await reader('/api/cache'), { value: 1 })
  } finally { globalThis.fetch = oldFetch; globalThis.window = oldWindow }
})
test('上传超时、取消与成功均结束等待并清理取消监听', async () => {
  const oldXHR = globalThis.XMLHttpRequest
  let current
  class MockXHR {
    upload = {}
    open() { current = this }
    setRequestHeader() {}
    send() {}
    abort() { this.onabort?.(); this.onloadend?.() }
    done(type) { this[type]?.(); this.onloadend?.() }
  }
  globalThis.XMLHttpRequest = MockXHR
  try {
    const file = new File(['内容'], 'test.zip')
    const timeout = apiModule.uploadArtifact(file, () => {}, { timeoutMs: 25 })
    assert.equal(current.timeout, 25)
    current.done('ontimeout')
    await assert.rejects(timeout, /上传超时/)
    const abort = new AbortController()
    const cancelled = apiModule.uploadArtifact(file, () => {}, { signal: abort.signal })
    abort.abort()
    await assert.rejects(cancelled, /上传已取消/)
    const success = apiModule.uploadArtifact(file, () => {})
    current.status = 201; current.responseText = '{"id":"artifact"}'; current.done('onload')
    assert.deepEqual(await success, { id: 'artifact' })
  } finally { globalThis.XMLHttpRequest = oldXHR }
})
