#!/usr/bin/env bash
# 提交前检查暂存区一致性：本项目没有 eslint/prettier，只核对「暂存的内容是不是最新的」。
# 口径：暂存区里有的文件，如果工作区还有改动，说明漏 git add —— 直接拦下，避免提交了旧版本。
set -uo pipefail

root="$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0
[ -n "$root" ] || exit 0
cd "$root" || exit 0

files=()
while IFS= read -r f; do
  [ -n "$f" ] || continue
  case "${f##*.}" in
    js | mjs | sh | md | json) files+=("$f") ;;
  esac
done < <(git diff --cached --name-only --diff-filter=ACMR)

count=${#files[@]}
if [ "$count" -eq 0 ]; then
  echo "[pre-commit] 暂存区没有需要核对的脚本/文档文件"
  exit 0
fi

for f in "${files[@]}"; do
  if [ -n "$(git diff --name-only -- "$f")" ]; then
    echo "❌ pre-commit：$f 还有未暂存改动，请先 git add 全部或 git restore --staged。" >&2
    exit 1
  fi
done

echo "[pre-commit] 暂存区一致：$count 个文件"
exit 0
