#!/usr/bin/env node
/**
 * @file 单行委托函数检查器：函数体只有一行、且这行只是把参数原样转给另一个函数，一律视为垃圾包装。
 * 典型：`function normalizeSentAt(v) { return toBusinessIso(v); }` —— 多一个名字、多一跳，读代码的人还得跟过去。
 * 做法：直接删掉包装函数，调用方改用被委托函数；被委托函数名字太专用就改成通用名，让所有人共用。
 * 用法：node scripts/check-delegate-wrapper.mjs [--all]；退出码 0 = 合规，1 = 有单行委托函数。
 * 暂存模式命中违规时扩大到全仓，把同名包装与委托到同目标的散落实现一并列出，避免改一个漏几个。
 * 豁免：函数上方写一行 `// delegate-ok: 原因`（接口实现、框架固定签名等）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, relFromRoot } from './utils/repo.mjs';
import { git, stagedAddedLines, stagedFiles } from './utils/git.mjs';
import { extName, walkFiles } from './utils/walk.mjs';
import { fail, pass, runWhenMain } from './utils/cli.mjs';

/** 依赖、构建产物与虚拟环境里的代码一概不查 */
const SKIP_PARTS = new Set([
  'node_modules', '.git', 'dist', 'build', 'target', 'coverage', '.venv', 'venv',
  '__pycache__', 'vendor', '.next', '.nuxt', 'out', '.githooks', '.github', '.debug',
  'docs',
]);

/** 参与检查的源码扩展名 */
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.py']);

/** 测试文件不查：测试里的辅助函数允许为了构造数据而包一层 */
const TEST_FILE = /\.(spec|test)\.[^.]+$|(Test|Tests)\.java$|^test_.*\.py$|.*_test\.py$/;

/** 不是函数声明的块关键字，避免把 if/for 当成方法 */
const BLOCK_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'else', 'do', 'try', 'return', 'new',
  'function', 'synchronized', 'foreach', 'case', 'throw', 'super', 'this', 'with', 'using', 'lock',
]);

/** 豁免标记 */
const EXEMPT = /delegate-ok/;

/** 文件是否属于检查范围 */
export function isCheckedFile(file) {
  const posix = file.replaceAll('\\', '/');
  if (!CODE_EXTS.has(extName(posix))) return false;
  if (TEST_FILE.test(path.basename(posix))) return false;
  return !posix.split('/').some((part) => SKIP_PARTS.has(part));
}

/**
 * 注释替换成空格、保留换行：保证后续行号与原文一一对应。
 * 字符串原样保留，防止把 URL、正则里的 // 当注释。
 */
export function blankComments(text, ext) {
  const python = ext === '.py';
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];

    if (python && ch === '#') {
      while (i < text.length && text[i] !== '\n') { out += ' '; i++; }
      continue;
    }
    // 行注释：整行都是注释，里面的反引号、引号一律不算字符串开头，
    // 否则注释里一个没闭合的 ` 就会把后面整段代码当成模板串。
    if (!python && ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') { out += ' '; i++; }
      continue;
    }
    if (!python && ch === '/' && next === '*') {
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        out += text[i] === '\n' ? '\n' : ' ';
        i++;
      }
      out += '  ';
      i += 2;
      continue;
    }
    if (python && (ch === '"' || ch === "'") && text.startsWith(ch.repeat(3), i)) {
      const quote = ch.repeat(3);
      out += quote;
      i += 3;
      while (i < text.length && !text.startsWith(quote, i)) {
        out += text[i] === '\n' ? '\n' : ' ';
        i++;
      }
      out += quote;
      i += 3;
      continue;
    }
    if (ch === '"' || ch === "'") {
      out += ch;
      i++;
      while (i < text.length) {
        const c = text[i];
        out += c;
        if (c === '\\') { out += text[i + 1] ?? ''; i += 2; continue; }
        i++;
        if (c === ch) break;
      }
      continue;
    }
    // 模板串：只有前一个字符像「值开始」时才当模板串。
    // 否则正则字符类里的反引号（如 /^(?:'x'|`y`)$/）会误开模板串，
    // 把后面整段代码吞进去。
    if (ch === '`') {
      const before = out.replace(/\s+$/, '');
      const prev = before[before.length - 1] ?? '';
      const startsValue = prev === '' || '(,=:[!&|?{};+-*%~^<>'.includes(prev);
      if (startsValue) {
        // 先找配对的结束反引号；找不到就不当模板串（否则会把后面整段吞掉）
        let j = i + 1;
        let closed = false;
        while (j < text.length) {
          const c = text[j];
          if (c === '\\') { j += 2; continue; }
          if (c === '\n') break;
          if (c === '`') { closed = true; j++; break; }
          j++;
        }
        if (closed) {
          out += text.slice(i, j);
          i = j;
          continue;
        }
      }
    }
    // 正则字面量：/.../flags —— 里面可能有 // 或 /*，不识别会把后面整段吃掉
    if (!python && ch === '/') {
      const before = out.replace(/\s+$/, '');
      const prev = before[before.length - 1] ?? '';
      // 前一个字符是标识符字符或右括号时，多半是除号不是正则
      const canBeRegex = !/[A-Za-z0-9_$)\]]/.test(prev);
      if (canBeRegex) {
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < text.length) {
          const c = text[j];
          if (c === '\\') { j += 2; continue; }
          if (c === '\n') break;
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) { closed = true; j++; break; }
          j++;
        }
        if (closed) {
          while (j < text.length && /[a-z]/.test(text[j])) j++;
          out += ' '.repeat(j - i);
          i = j;
          continue;
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}

/** 从 open 处的 { 开始找配对的 }，跳过字符串 */
function findBodyEnd(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < text.length) {
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i] === quote) break;
        i++;
      }
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return i;
  }
  return -1;
}

/** 建行号索引：给定字符偏移返回 1 基行号 */
function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return (offset) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** 参数是否无计算：裸标识符、成员链与固定字面量；带插值的模板串、嵌套调用、运算不算。 */
function isBareArg(raw) {
  const arg = raw.trim();
  if (arg === '') return true;
  if (/^(?:true|false|null|undefined|NaN|Infinity)$/.test(arg)) return true;
  // 字符串（单/双/反引号，反引号排除 ${ 插值）、数字（含负数与科学计数）
  if (/^(?:'[^']*'|"[^"]*"|`(?:[^`$]|\$(?!\{))*`)$/.test(arg)) return true;
  if (/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(arg)) return true;
  return /^(?:this|[A-Za-z_$][\w$]*)(?:\s*\.\s*[A-Za-z_$][\w$]*)*$/.test(arg);
}

/** 表达式是否「只调用一个函数，且实参都是裸值」 */
export function asSingleCall(expr) {
  let text = expr.trim().replace(/;\s*$/, '').trim();
  // `return (g(v));` 里的括号是多余的，剥掉后再判断，别漏报
  while (text.startsWith('(') && text.endsWith(')')) {
    let depth = 0;
    let wraps = true;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')' && --depth === 0 && i < text.length - 1) { wraps = false; break; }
    }
    if (!wraps) break;
    text = text.slice(1, -1).trim();
  }
  const m = text.match(/^(?:await\s+)?((?:this|[A-Za-z_$][\w$]*)(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\(([\s\S]*)\)$/);
  if (!m) return null;
  const callee = m[1].replace(/\s+/g, '');
  const args = m[2].trim() === '' ? [] : m[2].split(',');
  if (!args.every(isBareArg)) return null;
  return { callee, args };
}

/** 函数体是否只有一条 return 调用语句 */
function singleReturnCall(body) {
  const trimmed = body.trim();
  if (trimmed === '') return null;
  if (trimmed.includes(';') && !trimmed.endsWith(';')) return null;
  if (trimmed.slice(0, -1).includes(';')) return null;
  const withoutSemi = trimmed.replace(/;\s*$/, '').trim();
  if (!/^return\b/.test(withoutSemi)) return null;
  return asSingleCall(withoutSemi.replace(/^return\b/, ''));
}

/** 只认紧挨函数头的注释/注解块；中间隔了代码就停，避免豁免误伤下一个函数 */
function hasExemption(rawText, startLine) {
  const lines = rawText.split('\n');
  for (let i = startLine - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (EXEMPT.test(line)) return true;
    if (line === '' || /^(\/\/|\/\*|\*|#|@)/.test(line)) continue;
    break;
  }
  return false;
}

/** 收集花括号语言（Java / TS / JS / Vue）里的单行委托函数 */
function scanBraceLanguage(rawText, ext) {
  const text = blankComments(rawText, ext);
  const lineOf = lineIndex(text);
  const found = [];
  const seen = new Set();

  const consider = (name, headIndex, bodyStart, bodyEnd, expression) => {
    if (!name || BLOCK_KEYWORDS.has(name)) return;
    if (bodyEnd < 0) return;
    const body = expression ?? text.slice(bodyStart + 1, bodyEnd);
    const call = expression ? asSingleCall(expression) : singleReturnCall(body);
    if (!call) return;
    // 挡掉真递归（自己调自己），但 a.load() 调 b.load() 是委托，照报
    if (call.callee === name || call.callee === `this.${name}`) return;
    const line = lineOf(headIndex);
    // 同一个函数会被 function 与方法两条正则各命中一次，按函数体起点去重
    const key = String(bodyStart);
    if (seen.has(key)) return;
    seen.add(key);
    found.push({
      line,
      endLine: lineOf(Math.max(bodyStart, bodyEnd)),
      name,
      callee: call.callee,
      body: body.trim().replace(/\s+/g, ' ').slice(0, 80),
    });
  };

  // 形态一：function 声明 / 函数表达式
  for (const m of text.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
    const open = text.indexOf('{', m.index + m[0].length);
    const close = open < 0 ? -1 : findBodyEnd(text, open);
    consider(m[1], m.index, open, close);
  }

  // 形态二：具名箭头函数，含 `const f = async (v) => toIso(v)` 与块体写法
  const arrow = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::\s*[^=]+)?=\s*(?:async\s*)?(?:<[^>\n]+>\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::\s*[^=]*?)?\s*=>/g;
  for (const m of text.matchAll(arrow)) {
    let i = m.index + m[0].length;
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text[i] === '{') {
      const close = findBodyEnd(text, i);
      consider(m[1], m.index, i, close);
      continue;
    }
    const end = text.indexOf(';', i);
    const expression = text.slice(i, end < 0 ? text.length : end);
    consider(m[1], m.index, i, i, expression);
  }

  // 形态三：对象属性箭头，如 `const api = { f: (v) => g(v) }`
  const propArrow = /(?:^|[,{])\s*([A-Za-z_$][\w$]*)\s*:\s*(?:async\s*)?(?:<[^>\n]+>\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::\s*[^=]*?)?\s*=>/g;
  for (const m of text.matchAll(propArrow)) {
    let i = m.index + m[0].length;
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text[i] === '{') {
      const close = findBodyEnd(text, i);
      consider(m[1], m.index, i, close);
      continue;
    }
    // 对象属性箭头没有分号收尾，截到行尾或对象结束的 }，别把 } 算进表达式
    const lineEnd = text.indexOf('\n', i);
    const brace = text.indexOf('}', i);
    const end = Math.min(...[lineEnd, brace].filter((x) => x >= 0), text.length);
    consider(m[1], m.index, i, i, text.slice(i, end));
  }

  // 形态四：类方法 / 对象方法 / Java 方法，签名必须在同一行内闭合
  const method = /^(?!\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\b)[ \t]*(?:@[\w.]+(?:\([^)]*\))?\s+)*(?:(?:public|protected|private|static|final|abstract|synchronized|native|default|strictfp|async|override|readonly|virtual|internal)\s+)*(?:<[^>{}\n]+>\s+)?(?:[A-Za-z_$][\w$<>[\],.? ]*\s+)?([A-Za-z_$][\w$]*)\s*\(([^;{}]*)\)\s*(?:throws\s+[\w$.,<>\\[\]?\s]+)?(?::\s*[^{}\n]+)?\{/gm;
  for (const m of text.matchAll(method)) {
    const open = m.index + m[0].length - 1;
    const close = findBodyEnd(text, open);
    consider(m[1], m.index, open, close);
  }

  return found;
}

/** 收集 Python 里的单行委托函数，按缩进切函数体 */
function scanPython(rawText) {
  const text = blankComments(rawText, '.py');
  const lines = text.split('\n');
  const found = [];
  const def = /^([ \t]*)(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([\s\S]*?)\)\s*(?:->\s*[^:]+)?\s*:/;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(def);
    if (!m) continue;
    const indent = m[1].length;
    const name = m[2];
    const inline = lines[i].slice(m[0].length).trim();
    let body;
    if (inline !== '') {
      body = inline;
    } else {
      const statementLines = [];
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() === '') continue;
        const lead = lines[j].match(/^[ \t]*/)[0].length;
        if (lead <= indent) break;
        statementLines.push(lines[j].trim());
        if (statementLines.length > 1) break;
      }
      if (statementLines.length !== 1) continue;
      body = statementLines[0];
    }
    const call = singleReturnCall(body);
    if (!call) continue;
    if (call.callee === name || call.callee === `this.${name}`) continue;
    if (hasExemption(rawText, i)) continue;
    found.push({
      line: i + 1,
      endLine: inline !== '' ? i + 1 : i + 2,
      name,
      callee: call.callee,
      body: body.trim().replace(/\s+/g, ' ').slice(0, 80),
    });
  }
  return found;
}

/** 包装名与被委托名是否近名：去常见前缀后相同或包含，或编辑距离 ≤2。 */
export function isNearAlias(name, callee) {
  if (callee.includes('.')) return false;
  const strip = (s) => {
    const lower = s.toLowerCase();
    const prefixes = ['get','set','is','has','can','to','build','create','update','delete','list','query','find','parse','format','resolve','load','fetch','handle','on','ensure','compute','convert','normalize'];
    const hit = prefixes.find((p) => lower.startsWith(p) && lower.length > p.length + 1);
    return hit ? lower.slice(hit.length) : lower;
  };
  const a = strip(name);
  const b = strip(callee);
  if (a === b || a.includes(b) || b.includes(a)) return true;
  if (Math.abs(a.length - b.length) > 2) return false;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev.splice(0, prev.length, ...cur);
  }
  return prev[b.length] <= 2;
}

/** 从源码找单行委托：仅直接函数调用且包装名与被委托名近名，跨对象调用不算。 */
export function findDelegatingWrappers(rawText, ext) {
  const found = ext === '.py' ? scanPython(rawText) : scanBraceLanguage(rawText, ext);
  return found.filter(
    (item) => !hasExemption(rawText, item.line - 1) && !item.callee.includes('.') && isNearAlias(item.name, item.callee)
  );
}

/** 保留本次命中的暂存版本，再按名字把全仓同族实现一并列出；工作区与暂存区不同时命中不会消失 */
export function collectFamily(stagedViolations, wholeRepo) {
  if (stagedViolations.length === 0) return [];
  const family = [];
  const seen = new Set();
  const add = (item, fromStaged) => {
    const key = `${item.file}:${item.line}`;
    if (seen.has(key)) return;
    seen.add(key);
    family.push({ ...item, fromStaged });
  };
  for (const item of stagedViolations) add(item, true);
  const names = new Set(stagedViolations.flatMap((v) => [v.name, v.callee]).filter(Boolean));
  for (const item of wholeRepo) {
    if (!names.has(item.name) && !names.has(item.callee)) continue;
    add(item, false);
  }
  return family;
}

/** 全仓参与检查的源码文件，返回绝对路径。 */
function checkedAbsFiles() {
  return walkFiles(REPO_ROOT, {
    skipDirs: SKIP_PARTS,
    accept: (abs) => isCheckedFile(relFromRoot(abs)),
  });
}

function report(violations, scope) {
  if (violations.length === 0) pass(`委托函数合规：${scope}，没有单行转手函数`);

  const items = violations.map((v) => {
    const tag = v.fromStaged === false ? '同族扩散' : '本次命中';
    return `[${tag}] ${v.file}:${v.line}  ${v.name}() → ${v.callee}()\n      函数体：「${v.body}」`;
  });
  fail(`❌ 发现单行委托函数 ${violations.length} 个（函数体只有一行，且只是把参数原样转给另一个函数）：`, items, [
    '改法：删掉包装函数，调用方直接调被委托的函数；被委托的函数名太专用（如 toBusinessIso），',
    '      就把名字改成通用语义（如 formatDateTime），让所有调用方共用一处实现，别再各造一层壳。',
    '      确属接口实现、框架固定签名等必须保留的，在函数上方写一行 `// delegate-ok: 原因`。',
    '      本项目的接口实现与 Vue 组件事件处理可写成具名函数，但不要只做一次参数转手。',
  ]);
}

function main() {
  if (process.argv.includes('--all')) {
    const files = checkedAbsFiles();
    const violations = [];
    let scanned = 0;
    for (const abs of files) {
      const file = relFromRoot(abs);
      scanned++;
      for (const item of findDelegatingWrappers(fs.readFileSync(abs, 'utf8'), extName(file))) {
        violations.push({ ...item, file });
      }
    }
    violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    report(violations, `全仓库 ${scanned} 个业务源码文件（存量盘点）`);
    return;
  }

  const files = stagedFiles().filter(isCheckedFile);
  const stagedViolations = [];
  for (const file of files) {
    const added = new Set(stagedAddedLines(file).map((item) => item.no));
    if (added.size === 0) continue;
    const raw = git(['show', `:${file}`]);
    for (const item of findDelegatingWrappers(raw, extName(file))) {
      const touched = [...added].some((no) => no >= item.line && no <= item.endLine);
      if (touched) stagedViolations.push({ ...item, file });
    }
  }
  if (stagedViolations.length > 0) {
    const wholeRepo = [];
    for (const abs of checkedAbsFiles()) {
      const file = relFromRoot(abs);
      for (const item of findDelegatingWrappers(fs.readFileSync(abs, 'utf8'), extName(file))) {
        wholeRepo.push({ ...item, file });
      }
    }
    const family = collectFamily(stagedViolations, wholeRepo);
    report(family, `本次暂存 ${files.length} 个业务源码文件（已扩大到全仓同族）`);
    return;
  }
  report([], `本次暂存 ${files.length} 个业务源码文件`);
}

runWhenMain(import.meta.url, main);