/**
 * @file 仓库根与路径换算：检查器统一从同一个根算相对路径，输出 posix 分隔符。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 仓库根：本模块位于 <repo>/scripts/utils/，往上两级即仓库根。 */
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 把路径分隔符统一成正斜杠，便于与 docs/agents/LAYOUT.md 的登记路径比较。 */
export const toPosix = (file) => file.split(path.sep).join('/');

/** 绝对路径转仓库相对路径；仓库根自身返回 '.'。 */
export function relFromRoot(abs, root = REPO_ROOT) {
  return toPosix(path.relative(root, abs)) || '.';
}
