/**
 * @file git 只读查询：暂存文件、暂存新增行、忽略清单，检查器共用一套调用口径。
 */
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { REPO_ROOT, relFromRoot } from './repo.mjs';

/** 统一调 git：路径不做八进制转义、工作目录固定在仓库根、放大输出缓冲区。 */
export function git(args, options = {}) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    ...options,
  });
}

/** 与 git 相同的调用口径，失败时返回 null 而不抛出，供安装期脚本容错使用。 */
export function tryGit(args, options = {}) {
  try {
    return git(args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
  } catch {
    return null;
  }
}

/** 本次暂存的新增、修改、改名文件，返回仓库相对路径。 */
export function stagedFiles() {
  return git(['diff', '--cached', '--name-only', '--diff-filter=ACMR'])
    .split('\n').map((file) => file.trim()).filter(Boolean);
}

/** 从 `git diff -U0` 解出新增行的行号与原文。 */
export function parseAddedLines(diffText) {
  const added = [];
  let no = 0;
  for (const line of diffText.split('\n')) {
    const m = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
    if (m) { no = Number(m[1]); continue; }
    if (no && line.startsWith('+') && !line.startsWith('+++')) { added.push({ no, text: line.slice(1) }); no++; }
  }
  return added;
}

/** 某个暂存文件本次新增的行号与原文。 */
export function stagedAddedLines(file) {
  return parseAddedLines(git(['diff', '--cached', '-U0', '--', file]));
}

/** 批量判断哪些绝对路径被 .gitignore 覆盖；整批都没命中时 git 退出码为 1，按空集合处理。 */
export function ignoredSet(absPaths) {
  const ignored = new Set();
  if (absPaths.length === 0) return ignored;
  try {
    const res = execFileSync('git', ['-c', 'core.quotePath=false', 'check-ignore', '--stdin'], {
      cwd: REPO_ROOT,
      input: absPaths.map((abs) => relFromRoot(abs)).join('\n'),
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    for (const line of res.split('\n')) {
      if (line.trim()) ignored.add(path.resolve(REPO_ROOT, line.trim()));
    }
  } catch {
    // 没有被忽略的路径属于正常情况
  }
  return ignored;
}
