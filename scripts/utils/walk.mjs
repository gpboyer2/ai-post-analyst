/**
 * @file 目录遍历与扩展名判定：按目录名整棵跳过，按 accept 决定收哪些文件。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 依赖、构建产物与虚拟环境目录，源码检查器默认不进。 */
export const TOOL_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.vite', 'coverage', 'target',
  '.venv', 'venv', '__pycache__', 'vendor', '.next', '.nuxt', 'out',
]);

/** 扩展名，不带点、小写；用于按语言名分类。 */
export const extOf = (file) => path.extname(file).slice(1).toLowerCase();

/** 扩展名，带点、小写；用于和 '.vue' 这类后缀直接比较。 */
export const extName = (file) => path.extname(file).toLowerCase();

/** 递归收集文件绝对路径；目录名命中 skipDirs 就整棵跳过。 */
export function walkFiles(dir, { skipDirs = new Set(), accept = () => true } = {}, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skipDirs.has(entry.name)) walkFiles(abs, { skipDirs, accept }, out);
      continue;
    }
    if (entry.isFile() && accept(abs)) out.push(abs);
  }
  return out;
}

/** 递归收集目录绝对路径；maxDepth 从起点的一级子目录算起。 */
export function walkDirs(dir, { skipDirs = new Set(), maxDepth = Infinity } = {}, out = [], depth = 1) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || skipDirs.has(entry.name)) continue;
    const abs = path.join(dir, entry.name);
    out.push(abs);
    if (depth < maxDepth) walkDirs(abs, { skipDirs, maxDepth }, out, depth + 1);
  }
  return out;
}

/** 读文件并切成行数组。 */
export const readLines = (abs) => fs.readFileSync(abs, 'utf8').split('\n');
