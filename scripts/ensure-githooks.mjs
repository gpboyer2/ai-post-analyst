#!/usr/bin/env node
/**
 * @file 让 git 始终使用 .githooks 作为 hook 目录，并保证 hook 文件可执行。
 *
 * 本项目没有 package.json 的 prepare 钩子，所以这个脚本手动跑一次即可；
 * 换机器克隆后跑一次就行。
 * 用法：node scripts/ensure-githooks.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './utils/repo.mjs';
import { tryGit } from './utils/git.mjs';

function main() {
  const inside = tryGit(['rev-parse', '--is-inside-work-tree']);
  if (inside === null) {
    console.log('[ensure-githooks] 不在 git 仓库内，跳过');
    return;
  }

  const hookDir = path.join(REPO_ROOT, '.githooks');
  const preCommit = path.join(hookDir, 'pre-commit');
  if (!fs.existsSync(preCommit)) {
    console.error('[ensure-githooks] 找不到 .githooks/pre-commit，hook 未设置');
    return;
  }

  try {
    fs.chmodSync(preCommit, 0o755);
  } catch (error) {
    console.error(`[ensure-githooks] 设置可执行位失败：${error.message}`);
  }

  const result = tryGit(['config', 'core.hooksPath', '.githooks']);
  if (result === null) {
    console.error('[ensure-githooks] 写入 core.hooksPath 失败，请手动执行 git config core.hooksPath .githooks');
    return;
  }

  console.log('[ensure-githooks] core.hooksPath = .githooks');
}

main();
