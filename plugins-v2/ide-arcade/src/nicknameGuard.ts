/**
 * Local nickname compliance guard for IDE Arcade.
 * Zero-dependency pure TypeScript (runs synchronously in both browser and Node).
 * Blocked entries are stored strictly as salted SHA-256 hex digests.
 */

export const NICK_HASH_SALT = 'opsdeck_arcade_nick_v1:'

export const BLOCKED_NICK_HASHES: ReadonlySet<string> = new Set([
  '8345c4d71c2e1f2d780463e8d1360365660d47fe56049748883d70bdf151a27b',
  'adad0a9d7a09b606492c820a1b4664dad9aef988109f82d90f4bb9081a5a5052',
  '7bf17f1d78c35e14485d617dc61215f7979f619b56ca920d63beec4fc3659782',
  '1cbd7729c63f824e2f74311916a24b535ca37db271ef182c31eb84ef9c95ed29',
  '40469719e8b001fc3b2f1ed60c14305ab540e3f43288df0ac59b662c546f9c3f',
  'ac6d8f619536d74bb3e47f214c12b05a9ce7eba0e729dba78a3e0310c64e8dfe',
  '54e1ececeb6dd192f6b505f0d2d0d9fd84575c0a6437d69349a5aa9a31b2215a',
  '7731906ae716b85f08f51911d3dabdcdb393dbf6a8264d7bba50682a24e6adf8',
  'c5d501a6ed48645f13c3fb5edd74b42b76b88e579680bc3a31ae40e84a403b30',
  '9d2187d39fe497c8bdc5d00df2a719a053dc9ceb96eca00f13b326e7dd4a1b10',
  '78dc1e1f96016d740c62b2d40438182f5bd2f4efeb0f3811b1480d4b95df76cc',
  '5106c4cd2e50c2f75a1d6f72aaa67e600f1f937c1ed69a804d7b18546331de0d',
  '4f18ed7a5ccd188f13157b47b9b622a89dcecdf0e94f749f707a85ad519d7dfa',
  '3608f17786fec24503cfa3300b8f2e2213eb9cb75443911ccee9c1cd3566ef5b',
  '8772f0db34411e9f47cf2207a20dfcb0a2f275675df7c1171ebfb38dcd50d05a',
  'e48c04c903308dfadccfda4a8f5c649a69de270b75f01ab5b16db1cfe0e733e3',
  'e878ffac6f293be066f59da765465ae46ac72d95dc222e84c346239aa9ac7b38',
  'd25444c2ef352505bbaac7685ab263bfd086c3dbdf7e87a6895bad0b1c460ec7',
  'd7e90f4ca82e80bd65d9912283ded36a70ec6308d9048427b58e6b9eaec77cd1',
])

export type NicknameValidationCode =
  | 'empty'
  | 'length'
  | 'need_chinese'
  | 'invalid_chars'
  | 'default_placeholder'
  | 'sensitive'

export interface NicknameValidationResult {
  ok: boolean
  normalized: string
  code?: NicknameValidationCode
  reason?: string
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function encodeUtf8(input: string): Uint8Array {
  const bytes: number[] = []
  for (let i = 0; i < input.length; i += 1) {
    let cp = input.charCodeAt(i)
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = ((cp - 0xd800) << 10) + (next - 0xdc00) + 0x10000
        i += 1
      }
    }
    if (cp <= 0x7f) {
      bytes.push(cp)
    } else if (cp <= 0x7ff) {
      bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f))
    } else if (cp <= 0xffff) {
      bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
    } else {
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      )
    }
  }
  return Uint8Array.from(bytes)
}

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n))
}

/**
 * Synchronous UTF-8 aware SHA-256 returning a 64-char lowercase hex string.
 */
export function sha256Hex(input: string): string {
  const msg = encodeUtf8(input)
  const paddedLen = Math.ceil((msg.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(msg)
  padded[msg.length] = 0x80

  const view = new DataView(padded.buffer)
  const bitHi = Math.floor(msg.length / 0x20000000)
  const bitLo = (msg.length << 3) >>> 0
  view.setUint32(paddedLen - 8, bitHi, false)
  view.setUint32(paddedLen - 4, bitLo, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('')
}

/**
 * Normalizes a nickname for sensitive-word matching:
 * converts fullwidth ASCII to halfwidth, strips spaces/zero-width/punctuation,
 * keeps only CJK (\u4E00-\u9FFF) and ASCII alphanumeric chars, and lowercases.
 */
export function normalizeNicknameForCheck(raw: string): string {
  let out = ''
  for (const ch of String(raw ?? '')) {
    const code = ch.codePointAt(0) ?? 0
    let mapped = ch
    if (code >= 0xff01 && code <= 0xff5e) {
      mapped = String.fromCharCode(code - 0xfee0)
    } else if (code === 0x3000) {
      continue
    }
    if (/[\u4e00-\u9fffa-zA-Z0-9]/.test(mapped)) {
      out += mapped.toLowerCase()
    }
  }
  return out
}

const DEFAULT_PLACEHOLDER_RE = /^dev_\d+$/i
const HAS_CJK_RE = /[\u4e00-\u9fff]/
const ALLOWED_CHAR_RE = /^[\u4e00-\u9fffa-zA-Z0-9]+$/

function hasSensitiveToken(normalized: string, extraBlockedWords?: string[]): boolean {
  if (!normalized) return false
  const chars = Array.from(normalized)
  const maxLen = Math.min(12, chars.length)
  for (let len = 2; len <= maxLen; len += 1) {
    for (let start = 0; start <= chars.length - len; start += 1) {
      const slice = chars.slice(start, start + len).join('')
      if (BLOCKED_NICK_HASHES.has(sha256Hex(NICK_HASH_SALT + slice))) {
        return true
      }
    }
  }
  if (extraBlockedWords && extraBlockedWords.length > 0) {
    for (const word of extraBlockedWords) {
      const normWord = normalizeNicknameForCheck(word)
      if (normWord && normalized.includes(normWord)) {
        return true
      }
    }
  }
  return false
}

export function validateNickname(
  raw: string,
  extraBlockedWords?: string[]
): NicknameValidationResult {
  const trimmed = String(raw ?? '').trim()
  const normalized = normalizeNicknameForCheck(trimmed)

  if (!trimmed) {
    return { ok: false, normalized, code: 'empty', reason: '请输入昵称' }
  }

  if (DEFAULT_PLACEHOLDER_RE.test(trimmed)) {
    return {
      ok: false,
      normalized,
      code: 'default_placeholder',
      reason: '不能使用默认占位昵称，请修改为含中文的昵称',
    }
  }

  // Check sensitive digests before length / charset / CJK rules so obfuscated inputs
  // (e.g. spaced/punctuated or pure-ASCII tokens) report 'sensitive' cleanly.
  if (hasSensitiveToken(normalized, extraBlockedWords)) {
    return {
      ok: false,
      normalized,
      code: 'sensitive',
      reason: '昵称包含受限词，请更换其他昵称',
    }
  }

  const trimmedLen = Array.from(trimmed).length
  if (trimmedLen < 2 || trimmedLen > 8) {
    return {
      ok: false,
      normalized,
      code: 'length',
      reason: '昵称长度需为 2 至 8 个字符',
    }
  }

  if (!ALLOWED_CHAR_RE.test(trimmed)) {
    return {
      ok: false,
      normalized,
      code: 'invalid_chars',
      reason: '昵称仅支持中文、英文字母和数字',
    }
  }

  if (!HAS_CJK_RE.test(trimmed)) {
    return {
      ok: false,
      normalized,
      code: 'need_chinese',
      reason: '昵称需至少包含 1 个中文字符',
    }
  }

  return { ok: true, normalized }
}

export function isNicknameCompliant(raw: string, extraBlockedWords?: string[]): boolean {
  return validateNickname(raw, extraBlockedWords).ok
}
