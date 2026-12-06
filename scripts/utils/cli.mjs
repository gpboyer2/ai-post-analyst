/**
 * @file 检查器命令行公共出口：入口判定、通过文案、违规清单与退出码。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 只在被直接执行时跑 main；被 import 时不产生副作用。 */
export function runWhenMain(metaUrl, main) {
  if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(metaUrl)) main();
}

/** 通过：打印一行结论并以 0 结束。 */
export function pass(text) {
  console.log(text);
  process.exit(0);
}

/** 失败：打印标题、逐条违规与修复提示，以 1 结束。 */
export function fail(title, items, hints = []) {
  console.error(`${title}\n`);
  for (const item of items) console.error(`  · ${item}`);
  console.error('');
  for (const hint of hints) console.error(hint);
  process.exit(1);
}
