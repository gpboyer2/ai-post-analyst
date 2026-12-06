#!/usr/bin/env node
/**
 * @file 目录布局检查器（ai-post-analyst 专用）：目录清单只认 docs/agents/LAYOUT.md 的目录树。
 *
 * 检查五项：未登记目录、根目录越界文件、同义目录、图片散落、文件名不规范。
 * 目录登记深度到二级；本项目没有前端业务目录，三级目录不在检查范围。
 * 用法：node scripts/check-layout.mjs；退出码 0 = 合规，1 = 有违规。
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, relFromRoot } from './utils/repo.mjs';
import { ignoredSet } from './utils/git.mjs';
import { walkDirs, walkFiles } from './utils/walk.mjs';
import { fail, pass, runWhenMain } from './utils/cli.mjs';

/** 目录地图的唯一权威文档 */
const LAYOUT_MD = path.join(REPO_ROOT, 'docs', 'agents', 'LAYOUT.md');

/** 目录树在 LAYOUT.md 里的根节点名，用来定位那个代码块 */
const TREE_ROOT = 'ai-post-analyst/';

/** 登记深度上限：只强制登记到二级目录 */
const MAX_REGISTERED_DEPTH = 2;

/** 这些目录永远不参与检查：版本库内部、依赖、本地工具缓存 */
const ALWAYS_SKIP_DIRS = new Set(['.git', 'node_modules', '.meituan-catpaw']);

/** 同义目录黑名单。按用途归类，任何层级命中即违规。 */
const SYNONYM_DIRS = new Set([
  'screen', 'screens', 'screenshot', 'screenshots', 'captures', 'capture', 'snapshots', 'snapshot',
  'shots', 'shot', 'photo', 'photos', 'pic', 'pics', 'picture', 'pictures',
  'image', 'img', 'imgs', 'png', 'jpg', 'figure', 'figures',
  'media', 'res', 'resource', 'resources', 'static', 'asset',
  'output', 'outputs', 'out', 'export', 'exports', 'result', 'results',
  'dump', 'dumps', 'dist2', 'build2',
  'temp', 'tmp2', 'scratch', 'playground', 'demo', 'sandbox', 'experiment', 'experiments',
  'misc', 'others', 'miscellaneous', 'stuff', 'junk', 'trash',
  'bak', 'backup', 'backups', 'old', 'old2', 'legacy', 'copy', 'copies',
  'archive', 'archives', 'v2', 'new', 'final',
  'doc', 'docs2', 'document', 'documents', 'notes', 'reports', 'report',
  'test', 'tests2', '__tests__', 'spec', 'specs', 'e2e', 'cypress',
  'log', 'logs2', 'debug', 'trace',
]);

/** 根目录允许出现的文件；本仓库只有这些工程配置与说明文件。 */
const ROOT_ALLOWED_FILES = new Set([
  '.gitattributes', '.gitignore',
  'CONTRIBUTING.md', 'HANDOVER.md', 'LICENSE', 'README.md', 'README.en.md',
]);

/** 图片只许待在这几个登记过的资源目录里 */
const IMAGE_ALLOWED_DIRS = ['docs/assets/'];

/** 图片扩展名 */
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.bmp', '.ico']);

/** 文件名里出现这些，就是"第二版 / 备份"命名 */
const VERSION_SUFFIX = /([-_.](v\d+|new|old|final|final2|copy|bak|backup|orig|tmp|temp|draft|副本|备份|最终版?|新版|旧版))(\.[a-z0-9]+)?$/i;
const VERSION_BARE = /^(v\d+|new|old|final|final2|copy|bak|backup|orig|draft|副本|备份|最终版?|新版|旧版)(\.[a-z0-9]+)?$/i;

/** 本地密钥文件豁免命名检查 */
const isEnvFile = (base) => base === '.env' || base.startsWith('.env.');

const problems = [];

/**
 * 解析 docs/agents/LAYOUT.md 里以 ai-post-analyst/ 开头的那棵目录树。
 * 根节点只是树的名字，登记结果里要剥掉它，否则磁盘路径永远对不上。
 */
export function parseAgentTree(file = LAYOUT_MD) {
  const empty = { dirs: new Set(), ok: false };
  if (!fs.existsSync(file)) {
    problems.push('找不到 docs/agents/LAYOUT.md，无法校验目录布局');
    return empty;
  }

  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const start = lines.findIndex(
    (line, i) => line.trim().startsWith('```') && lines.slice(i + 1, i + 4).join('\n').includes(TREE_ROOT),
  );
  if (start === -1) {
    problems.push(`docs/agents/LAYOUT.md 里找不到目录树代码块（应包含 ${TREE_ROOT}）`);
    return empty;
  }

  const dirs = new Set();
  const stack = [];

  // 根节点可以单独占一行写名字，也可以写成 ├── ai-post-analyst/；两种都要正确剥掉根名。
  const rootOnOwnLine = lines[start + 1] !== undefined && lines[start + 1].trim() === TREE_ROOT;

  for (const line of lines.slice(start + 1)) {
    if (line.trim().startsWith('```')) break;

    // 每级缩进 4 个字符：要么是 "│   " 要么是 "    "
    const match = line.match(/^((?:│ {3}| {4})*)[├└]── (.+)$/);
    if (!match) continue;

    const depth = match[1].length / 4;
    const token = match[2].trim().split(/\s+/)[0];
    const name = token.replace(/\/$/, '');

    stack.length = depth;
    stack.push(name);
    const full = (rootOnOwnLine ? stack : stack.slice(1)).join('/');

    if (token.endsWith('/') && full) dirs.add(full);
  }

  return { dirs, ok: true };
}

/**
 * 算出哪些目录属于"运行期产物、可以完全放开"：
 * 目录自己被 .gitignore 挡掉，或目录里所有文件都被挡。
 */
function exemptDirs(diskDirs, diskFiles, ignored) {
  const exempt = new Set();
  for (const dir of diskDirs) {
    if (ignored.has(dir)) {
      exempt.add(dir);
      continue;
    }
    const prefix = dir + path.sep;
    const inside = diskFiles.filter((file) => file.startsWith(prefix));
    if (inside.length > 0 && inside.every((file) => ignored.has(file))) exempt.add(dir);
  }
  return exempt;
}

function main() {
  const { dirs: knownDirs } = parseAgentTree();

  // 一次性把所有目录与文件的忽略状态查出来，后面几项检查共用
  const diskDirs = walkDirs(REPO_ROOT, { skipDirs: ALWAYS_SKIP_DIRS, maxDepth: MAX_REGISTERED_DEPTH });
  const diskFiles = walkFiles(REPO_ROOT, {
    skipDirs: ALWAYS_SKIP_DIRS,
    accept: (abs) => !ALWAYS_SKIP_DIRS.has(path.basename(abs)),
  });
  const ignored = ignoredSet([...diskDirs, ...diskFiles]);
  const exempt = exemptDirs(diskDirs, diskFiles, ignored);

  // ---- 检查 1：未登记目录（深度到二级）----
  const unregistered = diskDirs
    .filter((abs) => !exempt.has(abs))
    .map((abs) => relFromRoot(abs))
    .filter((p) => p.split('/').length <= MAX_REGISTERED_DEPTH && !knownDirs.has(p));

  // ---- 检查 2：根目录越界（被 .gitignore 覆盖的本地文件不算）----
  const rootIntruders = fs
    .readdirSync(REPO_ROOT, { withFileTypes: true })
    .filter((e) => e.isFile() && !ignored.has(path.join(REPO_ROOT, e.name)))
    .filter((e) => !ROOT_ALLOWED_FILES.has(e.name))
    .map((e) => e.name);

  // ---- 检查 3：同义目录名（已登记或运行期产物放行）----
  const synonyms = diskDirs
    .filter((abs) => SYNONYM_DIRS.has(path.basename(abs).toLowerCase()))
    .filter((abs) => !exempt.has(abs))
    .map((abs) => relFromRoot(abs))
    .filter((p) => p.split('/').length <= MAX_REGISTERED_DEPTH && !knownDirs.has(p));

  // ---- 检查 4 / 5：图片散落 + 文件名不规范 ----
  const misplacedImages = [];
  const badNames = [];
  for (const abs of diskFiles) {
    // 被 gitignore 覆盖的文件不参与检查（日志、构建输出、运行期数据）
    if (ignored.has(abs)) continue;
    const p = relFromRoot(abs);
    const base = path.basename(abs);

    if (IMAGE_EXTS.has(path.extname(base).toLowerCase())) {
      const inAllowed = IMAGE_ALLOWED_DIRS.some((dir) => p.startsWith(dir));
      if (!inAllowed) misplacedImages.push(p);
    }

    if (isEnvFile(base)) continue;
    const stem = base.replace(/\.[^.]+$/, '');
    if (VERSION_SUFFIX.test(base) || VERSION_BARE.test(base) || VERSION_BARE.test(stem) || /\s/.test(base)) {
      badNames.push(p);
    }
  }

  for (const p of unregistered) {
    problems.push(`未登记目录：${p}\n     → 先查 docs/agents/LAYOUT.md「想干的事 → 放哪」表，能对上就放过去；确实要新建，先把条目写进目录树。`);
  }
  for (const name of rootIntruders) {
    problems.push(`根目录越界文件：${name}\n     → 根级只允许工程配置与说明文件；规则文档放 docs/agents/，脚本放 scripts/。`);
  }
  for (const p of synonyms) {
    problems.push(`同义目录名：${p}\n     → 这个用途在 docs/agents/LAYOUT.md 里已有登记位置，换名字另造一份同样是违规；清空后删掉它。`);
  }
  for (const p of misplacedImages) {
    problems.push(`图片放错位置：${p}\n     → 图片只放 docs/assets/。`);
  }
  for (const p of badNames) {
    problems.push(`文件名不规范：${p}\n     → 文件名不用空格、不许出现 v2/new/final/copy/副本 这类"第二版"命名；中文文件名可以。要改就改原文件。`);
  }

  if (problems.length === 0) {
    pass(`布局合规：${diskDirs.length} 个目录、${diskFiles.length} 个文件全部落在 docs/agents/LAYOUT.md 登记范围内`);
  }

  fail(`❌ 目录布局违规 ${problems.length} 处：`, problems, [
    '规则见 docs/agents/LAYOUT.md「一、目录地图（唯一权威 · 白名单）」。',
  ]);
}

runWhenMain(import.meta.url, main);
