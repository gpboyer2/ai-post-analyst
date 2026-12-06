#!/usr/bin/env node
/**
 * @file 单文件行数检查器（ai-post-analyst 专用）。
 *
 * 本项目只有一个业务代码文件：tampermonkey/ai-post-analyst.user.js。
 * 油猴脚本必须单文件交付（油猴只加载一个入口），拆不开，
 * 所以它按存量基线管理：只许被拆短，不许继续变长。
 * scripts/ 下的检查器与 tests/ 下的夹具按普通阈值 700 行管。
 *
 * 存量超长文件登记在 scripts/file-length-baseline.json：基线内的文件只许被拆短，
 * 不许继续变长；基线外的文件一旦超阈值就拦。
 *
 * 用法：node scripts/check-file-length.mjs [--all] [--update-baseline]
 * 退出码：0 = 合规，1 = 有文件超长或基线被拉长
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './utils/repo.mjs';
import { git, stagedFiles } from './utils/git.mjs';
import { TOOL_DIRS, extName, walkFiles } from './utils/walk.mjs';
import { fail, pass, runWhenMain } from './utils/cli.mjs';

/** 阈值：本项目没有 UI 文件，只有一份油猴脚本与若干检查器。 */
export const LIMITS = { ui: 600, code: 700 };

/** 业务代码所在目录，相对仓库根。 */
export const BUSINESS_DIRS = ['tampermonkey', 'scripts', 'tests'];

/** 存量基线文件。 */
const BASELINE_PATH = path.join(REPO_ROOT, 'scripts', 'file-length-baseline.json');

const UI_EXTS = new Set(['.vue', '.tsx']);
const CODE_EXTS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.user.js']);

/** 油猴脚本：油猴只加载一个入口，拆不开，只能靠基线管住不继续变长。 */
const USERSCRIPT = 'tampermonkey/ai-post-analyst.user.js';

/**
 * 统计文件行数。
 *
 * 口径是"编辑器里看到的行数"：文件末尾那个换行符不再多算一行。
 */
export function countLines(text) {
  if (text.length === 0) return 0;
  const breaks = text.split('\n').length - 1;
  return text.endsWith('\n') ? breaks : breaks + 1;
}

/** 该文件的阈值；不在业务源码名单里返回 null。 */
export function limitFor(file) {
  if (file === USERSCRIPT) return LIMITS.code;
  const ext = extName(file);
  if (UI_EXTS.has(ext)) return LIMITS.ui;
  if (CODE_EXTS.has(ext) || file.endsWith('.user.js')) return LIMITS.code;
  return null;
}

/** 是否算业务代码文件：扩展名在名单里，且不是类型声明文件。 */
function isBusinessCodeFile(absPath) {
  const base = path.basename(absPath);
  if (base.endsWith('.d.ts')) return false;
  return limitFor(base) !== null;
}

/** 扫描全部业务代码文件。root 可在测试外的场景下覆盖，便于单独盘点某个目录。 */
export function scanBusinessFiles({ root = REPO_ROOT, dirs = BUSINESS_DIRS } = {}) {
  const scanned = [];
  for (const dir of dirs) {
    const absDir = path.join(root, dir);
    if (!fs.existsSync(absDir)) continue;
    for (const abs of walkFiles(absDir, { skipDirs: TOOL_DIRS, accept: isBusinessCodeFile })) {
      const file = path.relative(root, abs).split(path.sep).join('/');
      const lines = countLines(fs.readFileSync(abs, 'utf8'));
      scanned.push({ file, lines, limit: limitFor(file) });
    }
  }
  scanned.sort((a, b) => a.file.localeCompare(b.file));
  return { scanned };
}

/** 读存量基线；文件缺失或格式不合法时按空基线处理。 */
export function readBaseline(file = BASELINE_PATH) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
      if (Number.isInteger(value) && value > 0) out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

/** 写存量基线。 */
function writeBaseline(baseline, file = BASELINE_PATH) {
  const sorted = Object.keys(baseline).sort().reduce((acc, key) => {
    acc[key] = baseline[key];
    return acc;
  }, {});
  fs.writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`, 'utf8');
}

/**
 * 判定单个文件：基线内只拦"继续变长"，基线外只拦"超阈值"。
 * 返回 null 表示通过。
 */
export function judge({ file, lines, baseline }) {
  const limit = limitFor(file);
  if (limit === null) return null;
  const base = baseline[file];
  if (base !== undefined) {
    if (lines > base) return { file, kind: 'growing', lines, limit, base };
    return null;
  }
  if (lines > limit) return { file, kind: 'over', lines, limit, base: null };
  return null;
}

/** 本次暂存的业务源码文件：与全量模式同口径，只看业务目录、排除类型声明。 */
function stagedBusinessFiles() {
  return stagedFiles().filter(
    (file) => BUSINESS_DIRS.some((dir) => file.startsWith(`${dir}/`)) && isBusinessCodeFile(file),
  );
}

/** 按当前磁盘内容重写基线：只下调或移除，绝不调高。 */
function updateBaseline(scanned, baseline) {
  const next = {};
  let lowered = 0;
  let removed = 0;
  for (const item of scanned) {
    const base = baseline[item.file];
    if (base === undefined) {
      if (item.lines > item.limit) next[item.file] = item.lines;
      continue;
    }
    if (item.lines > item.limit && item.lines <= base) {
      next[item.file] = item.lines;
      if (item.lines < base) lowered++;
    } else if (item.lines > base) {
      next[item.file] = base;
    } else {
      removed++;
    }
  }
  writeBaseline(next);
  return { lowered, removed, kept: Object.keys(next).length };
}

function format(violation) {
  if (violation.kind === 'growing') {
    return `${violation.file}  ${violation.lines} 行，存量基线 ${violation.base} 行 → 又变长了 ${violation.lines - violation.base} 行`;
  }
  const over = violation.lines - violation.limit;
  return `${violation.file}  ${violation.lines} 行，上限 ${violation.limit} 行（超出 ${over} 行）`;
}

function main() {
  const all = process.argv.includes('--all');
  const rebuild = process.argv.includes('--update-baseline');
  const baseline = readBaseline();

  if (rebuild) {
    const { scanned } = scanBusinessFiles();
    if (scanned.length === 0) {
      console.error('❌ 一个业务代码文件都没扫到：检查范围应为 tampermonkey/、scripts/、tests/。');
      process.exit(1);
    }
    const { lowered, removed, kept } = updateBaseline(scanned, baseline);
    console.log(`已更新 ${path.relative(REPO_ROOT, BASELINE_PATH)}：保留 ${kept} 个存量超长文件，下调 ${lowered} 个，移除 ${removed} 个`);
    return;
  }

  let scanned = null;
  const violations = [];
  let scope = '';

  if (all) {
    scanned = scanBusinessFiles().scanned;
    scope = `全仓库共 ${scanned.length} 个业务源码文件`;
    for (const item of scanned) {
      const hit = judge({ ...item, baseline });
      if (hit) violations.push(hit);
    }
  } else {
    const files = stagedBusinessFiles();
    if (files.length === 0) pass('行数合规：暂存区没有业务源码文件');
    scope = `本次暂存 ${files.length} 个业务源码文件`;
    for (const file of files) {
      const lines = countLines(git(['show', `:${file}`]));
      const hit = judge({ file, lines, baseline });
      if (hit) violations.push(hit);
    }
  }

  if (violations.length === 0) {
    const maxFile = scanned?.reduce((best, cur) => (cur.lines > best.lines ? cur : best), { lines: 0, file: '无' });
    const tail = maxFile ? `（当前最大 ${maxFile.lines} 行：${maxFile.file}）` : '';
    pass(`行数合规：${scope}（油猴脚本 ≤${LIMITS.code}，脚本 ≤${LIMITS.code}，存量基线只减不增）${tail}`);
  }

  fail(`❌ 行数违规 ${violations.length} 处：`, violations.map(format), [
    '拆法：按职责把文件切成几个模块，每个文件只留一件事；不要靠压缩排版过关。',
    '油猴脚本拆不开，只能持续压缩：把功能并入既有模块，别再加新层。',
    '存量超长文件确实被拆短后，跑 node scripts/check-file-length.mjs --update-baseline 下调基线。',
  ]);
}

runWhenMain(import.meta.url, main);
