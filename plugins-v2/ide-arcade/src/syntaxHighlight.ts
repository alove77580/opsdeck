// 作者：Lethe；创建日期：2026-12-30。

export type SyntaxLang = 'java' | 'ts';

export interface SyntaxToken {
  text: string;
  cls: string;
}

const JAVA_KEYWORDS = new Set([
  'abstract',
  'assert',
  'boolean',
  'break',
  'byte',
  'case',
  'catch',
  'char',
  'class',
  'const',
  'continue',
  'default',
  'do',
  'double',
  'else',
  'enum',
  'extends',
  'false',
  'final',
  'finally',
  'float',
  'for',
  'goto',
  'if',
  'implements',
  'import',
  'instanceof',
  'int',
  'interface',
  'long',
  'native',
  'new',
  'non-sealed',
  'null',
  'package',
  'permits',
  'private',
  'protected',
  'public',
  'record',
  'return',
  'sealed',
  'short',
  'static',
  'strictfp',
  'super',
  'switch',
  'synchronized',
  'this',
  'throw',
  'throws',
  'transient',
  'true',
  'try',
  'var',
  'void',
  'volatile',
  'while'
]);

const TS_KEYWORDS = new Set([
  'abstract',
  'any',
  'as',
  'bigint',
  'boolean',
  'break',
  'class',
  'const',
  'constructor',
  'declare',
  'enum',
  'extends',
  'false',
  'function',
  'get',
  'implements',
  'in',
  'infer',
  'instanceof',
  'interface',
  'is',
  'keyof',
  'let',
  'module',
  'namespace',
  'never',
  'new',
  'null',
  'number',
  'object',
  'of',
  'override',
  'private',
  'protected',
  'public',
  'readonly',
  'satisfies',
  'set',
  'static',
  'string',
  'super',
  'symbol',
  'this',
  'true',
  'type',
  'typeof',
  'undefined',
  'unknown',
  'var',
  'void'
]);

const TS_CONTROL = new Set([
  'async',
  'await',
  'case',
  'catch',
  'continue',
  'default',
  'do',
  'else',
  'export',
  'finally',
  'for',
  'from',
  'if',
  'import',
  'return',
  'switch',
  'throw',
  'try',
  'while',
  'yield'
]);

function isIdentStart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (
    (c >= 65 && c <= 90) ||
    (c >= 97 && c <= 122) ||
    c === 95 ||
    c === 36
  );
}

function isIdentPart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return isIdentStart(ch) || (c >= 48 && c <= 57);
}

function isDigit(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

function isHexDigit(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (
    (c >= 48 && c <= 57) ||
    (c >= 65 && c <= 70) ||
    (c >= 97 && c <= 102)
  );
}

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r';
}

function isUpperConstant(word: string): boolean {
  return word.length >= 2 && /^[A-Z][A-Z0-9_]+$/.test(word);
}

function isCapitalizedType(word: string): boolean {
  return word.length >= 1 && /^[A-Z][A-Za-z0-9_$]*$/.test(word);
}

function pushToken(tokens: SyntaxToken[], text: string, cls: string): void {
  if (!text) return;
  const prev = tokens[tokens.length - 1];
  if (prev && prev.cls === cls) {
    prev.text += text;
  } else {
    tokens.push({ text, cls });
  }
}

function peekNextNonWs(line: string, index: number): string {
  let j = index;
  while (j < line.length && isWhitespace(line[j])) j++;
  return j < line.length ? line[j] : '';
}

function prevNonWsToken(tokens: SyntaxToken[]): SyntaxToken | null {
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (tokens[i].text.trim().length > 0) return tokens[i];
  }
  return null;
}

function scanNumber(line: string, start: number, allowBigInt: boolean): number {
  let i = start;
  if (line[i] === '0' && i + 1 < line.length) {
    const next = line[i + 1];
    if (next === 'x' || next === 'X') {
      i += 2;
      while (i < line.length && (isHexDigit(line[i]) || line[i] === '_')) i++;
      if (allowBigInt && line[i] === 'n') i++;
      return i;
    }
    if (next === 'b' || next === 'B') {
      i += 2;
      while (i < line.length && (line[i] === '0' || line[i] === '1' || line[i] === '_')) i++;
      if (allowBigInt && line[i] === 'n') i++;
      return i;
    }
    if (next === 'o' || next === 'O') {
      i += 2;
      while (i < line.length && ((line[i] >= '0' && line[i] <= '7') || line[i] === '_')) i++;
      if (allowBigInt && line[i] === 'n') i++;
      return i;
    }
  }
  while (i < line.length && (isDigit(line[i]) || line[i] === '_')) i++;
  if (line[i] === '.' && i + 1 < line.length && isDigit(line[i + 1])) {
    i++;
    while (i < line.length && (isDigit(line[i]) || line[i] === '_')) i++;
  }
  if (i < line.length && (line[i] === 'e' || line[i] === 'E')) {
    let j = i + 1;
    if (line[j] === '+' || line[j] === '-') j++;
    if (j < line.length && isDigit(line[j])) {
      i = j;
      while (i < line.length && (isDigit(line[i]) || line[i] === '_')) i++;
    }
  }
  if (allowBigInt) {
    if (line[i] === 'n') i++;
  } else if (i < line.length && 'lLfFdD'.includes(line[i])) {
    i++;
  }
  return i;
}

function scanQuoted(line: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '\\') {
      i = Math.min(line.length, i + 2);
      continue;
    }
    if (ch === quote) {
      return i + 1;
    }
    i++;
  }
  return i;
}

function tokenizeJavaLine(
  line: string,
  state: { inBlockComment: boolean; inTextBlock: boolean }
): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let i = 0;

  while (i < line.length) {
    if (state.inBlockComment) {
      const end = line.indexOf('*/', i);
      if (end === -1) {
        pushToken(tokens, line.slice(i), 'sh-cm');
        return tokens;
      }
      pushToken(tokens, line.slice(i, end + 2), 'sh-cm');
      i = end + 2;
      state.inBlockComment = false;
      continue;
    }

    if (state.inTextBlock) {
      const end = line.indexOf('"""', i);
      if (end === -1) {
        pushToken(tokens, line.slice(i), 'sh-str');
        return tokens;
      }
      pushToken(tokens, line.slice(i, end + 3), 'sh-str');
      i = end + 3;
      state.inTextBlock = false;
      continue;
    }

    const ch = line[i];

    if (isWhitespace(ch)) {
      let j = i + 1;
      while (j < line.length && isWhitespace(line[j])) j++;
      pushToken(tokens, line.slice(i, j), '');
      i = j;
      continue;
    }

    // 注释优先级高于字符串与注解
    if (ch === '/' && line[i + 1] === '/') {
      pushToken(tokens, line.slice(i), 'sh-cm');
      return tokens;
    }
    if (ch === '/' && line[i + 1] === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end === -1) {
        pushToken(tokens, line.slice(i), 'sh-cm');
        state.inBlockComment = true;
        return tokens;
      }
      pushToken(tokens, line.slice(i, end + 2), 'sh-cm');
      i = end + 2;
      continue;
    }

    // Java 文本块 """..."""
    if (ch === '"' && line.slice(i, i + 3) === '"""') {
      const end = line.indexOf('"""', i + 3);
      if (end === -1) {
        pushToken(tokens, line.slice(i), 'sh-str');
        state.inTextBlock = true;
        return tokens;
      }
      pushToken(tokens, line.slice(i, end + 3), 'sh-str');
      i = end + 3;
      continue;
    }

    // 字符串与字符字面量
    if (ch === '"' || ch === "'") {
      const end = scanQuoted(line, i, ch);
      pushToken(tokens, line.slice(i, end), 'sh-str');
      i = end;
      continue;
    }

    // 注解（@Override、@PutMapping 等）
    if (ch === '@' && i + 1 < line.length && isIdentStart(line[i + 1])) {
      let j = i + 2;
      while (j < line.length && isIdentPart(line[j])) j++;
      pushToken(tokens, line.slice(i, j), 'sh-ann');
      i = j;
      continue;
    }

    // 数字字面量
    if (isDigit(ch)) {
      const end = scanNumber(line, i, false);
      pushToken(tokens, line.slice(i, end), 'sh-num');
      i = end;
      continue;
    }

    // 标识符
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < line.length && isIdentPart(line[j])) j++;
      const word = line.slice(i, j);
      const nextCh = peekNextNonWs(line, j);
      const prev = prevNonWsToken(tokens);
      const isAfterDot = prev !== null && prev.text === '.';

      if (JAVA_KEYWORDS.has(word)) {
        pushToken(tokens, word, 'sh-kw');
      } else if (nextCh === '(' && !isCapitalizedType(word)) {
        pushToken(tokens, word, 'sh-fn');
      } else if (isUpperConstant(word)) {
        pushToken(tokens, word, 'sh-field');
      } else if (isCapitalizedType(word)) {
        pushToken(tokens, word, 'sh-type');
      } else if (nextCh === '(') {
        pushToken(tokens, word, 'sh-fn');
      } else if (isAfterDot && nextCh !== '(') {
        pushToken(tokens, word, 'sh-field');
      } else {
        pushToken(tokens, word, '');
      }
      i = j;
      continue;
    }

    // 标点与运算符
    pushToken(tokens, ch, 'sh-punct');
    i++;
  }

  return tokens;
}

interface TsState {
  inBlockComment: boolean;
  /** 嵌套模板字符串 `${...}` 花括号计数的深度栈。 */
  templateBraceStack: number[];
  inTemplate: boolean;
}

function tokenizeTsLine(line: string, state: TsState): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let i = 0;

  while (i < line.length) {
    if (state.inBlockComment) {
      const end = line.indexOf('*/', i);
      if (end === -1) {
        pushToken(tokens, line.slice(i), 'sh-cm');
        return tokens;
      }
      pushToken(tokens, line.slice(i, end + 2), 'sh-cm');
      i = end + 2;
      state.inBlockComment = false;
      continue;
    }

    if (state.inTemplate) {
      let j = i;
      while (j < line.length) {
        const tch = line[j];
        if (tch === '\\') {
          j = Math.min(line.length, j + 2);
          continue;
        }
        if (tch === '`') {
          pushToken(tokens, line.slice(i, j + 1), 'sh-str');
          i = j + 1;
          state.inTemplate = false;
          break;
        }
        if (tch === '$' && line[j + 1] === '{') {
          pushToken(tokens, line.slice(i, j), 'sh-str');
          pushToken(tokens, '${', 'sh-punct');
          i = j + 2;
          state.inTemplate = false;
          state.templateBraceStack.push(0);
          break;
        }
        j++;
      }
      if (state.inTemplate && j >= line.length) {
        pushToken(tokens, line.slice(i), 'sh-str');
        return tokens;
      }
      continue;
    }

    const ch = line[i];

    if (isWhitespace(ch)) {
      let j = i + 1;
      while (j < line.length && isWhitespace(line[j])) j++;
      pushToken(tokens, line.slice(i, j), '');
      i = j;
      continue;
    }

    // 跟踪模板表达式 `${...}` 内的花括号嵌套
    if (state.templateBraceStack.length > 0) {
      if (ch === '{') {
        state.templateBraceStack[state.templateBraceStack.length - 1]++;
        pushToken(tokens, '{', 'sh-punct');
        i++;
        continue;
      }
      if (ch === '}') {
        const top = state.templateBraceStack[state.templateBraceStack.length - 1];
        if (top === 0) {
          state.templateBraceStack.pop();
          pushToken(tokens, '}', 'sh-punct');
          i++;
          state.inTemplate = true;
          continue;
        }
        state.templateBraceStack[state.templateBraceStack.length - 1] = top - 1;
        pushToken(tokens, '}', 'sh-punct');
        i++;
        continue;
      }
    }

    // 注释优先级高于字符串
    if (ch === '/' && line[i + 1] === '/') {
      pushToken(tokens, line.slice(i), 'sh-cm');
      return tokens;
    }
    if (ch === '/' && line[i + 1] === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end === -1) {
        pushToken(tokens, line.slice(i), 'sh-cm');
        state.inBlockComment = true;
        return tokens;
      }
      pushToken(tokens, line.slice(i, end + 2), 'sh-cm');
      i = end + 2;
      continue;
    }

    // 模板字符串
    if (ch === '`') {
      pushToken(tokens, '`', 'sh-str');
      i++;
      state.inTemplate = true;
      continue;
    }

    // 单引号/双引号字符串
    if (ch === '"' || ch === "'") {
      const end = scanQuoted(line, i, ch);
      pushToken(tokens, line.slice(i, end), 'sh-str');
      i = end;
      continue;
    }

    // 数字字面量
    if (isDigit(ch)) {
      const end = scanNumber(line, i, true);
      pushToken(tokens, line.slice(i, end), 'sh-num');
      i = end;
      continue;
    }

    // 标识符
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < line.length && isIdentPart(line[j])) j++;
      const word = line.slice(i, j);
      const nextCh = peekNextNonWs(line, j);
      const prev = prevNonWsToken(tokens);
      const isAfterDot = prev !== null && (prev.text === '.' || prev.text === '?.');
      const isOptionalProp = nextCh === '?' && line[j + 1] === ':';

      if (TS_CONTROL.has(word)) {
        pushToken(tokens, word, 'sh-ctrl');
      } else if (TS_KEYWORDS.has(word)) {
        pushToken(tokens, word, 'sh-kw');
      } else if (nextCh === '(') {
        pushToken(tokens, word, isCapitalizedType(word) && prev?.text === 'new' ? 'sh-type' : 'sh-fn');
      } else if (isCapitalizedType(word) && !isAfterDot) {
        pushToken(tokens, word, 'sh-type');
      } else if (isAfterDot || nextCh === ':' || isOptionalProp) {
        pushToken(tokens, word, 'sh-prop');
      } else {
        pushToken(tokens, word, '');
      }
      i = j;
      continue;
    }

    // 可选链运算符 `?.`
    if (ch === '?' && line[i + 1] === '.') {
      pushToken(tokens, '?.', 'sh-punct');
      i += 2;
      continue;
    }

    pushToken(tokens, ch, 'sh-punct');
    i++;
  }

  return tokens;
}

/**
 * 零依赖逐行分词器，返回纯词法单元数组，
 * 供 Vue 通过 `<span>` 安全渲染，避免使用 `innerHTML`/`v-html`。
 */
export function tokenizeCode(code: string, lang: SyntaxLang): SyntaxToken[][] {
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  if (lang === 'java') {
    const state = { inBlockComment: false, inTextBlock: false };
    return lines.map((line) => tokenizeJavaLine(line, state));
  }
  const state: TsState = {
    inBlockComment: false,
    templateBraceStack: [],
    inTemplate: false
  };
  return lines.map((line) => tokenizeTsLine(line, state));
}
