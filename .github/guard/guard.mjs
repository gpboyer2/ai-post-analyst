#!/usr/bin/env node
/** 通用合并门禁：分支名 / PR 标题 / 删除文件 / 版本号 / 外部越界。 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const env = process.env;
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' });
const base = env.BASE_REF || 'main';
try { git('fetch', '--no-tags', 'origin', base); } catch {}
const B = 'origin/' + base;
const show = (p) => { try { return git('show', B + ':' + p); } catch { return ''; } };
const read = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const changed = git('diff', '--name-only', B + '...HEAD').split('\n').filter(Boolean);
const deleted = git('diff', '--diff-filter=D', '--name-only', B + '...HEAD').split('\n').filter(Boolean);
const labels = (() => { try { return JSON.parse(env.LABELS || '[]'); } catch { return []; } })();
const actor = env.ACTOR || ''; const owner = env.REPO_OWNER || 'gpboyer2';
const headRef = env.HEAD_REF || '';

// 机器人分支/账号：工具自动生成的分支名不受命名规范约束
const isBot = /\[bot\]$/i.test(actor)
  || /release-please|dependabot|renovate|github-actions/i.test(actor)
  || /^(release-please|dependabot|renovate|github-actions|snyk|whitesource)[/-]/i.test(headRef);

// ── 命名规范：标题、分支、tag 共用同一套 type 词表；新增命名面只在这里加一条规则 ──
const TYPES = ['feat','fix','refactor','docs','chore','test','perf','build','ci','style','hotfix','revert'];
const TYPES_RE = TYPES.join('|');
const TITLE_RE = new RegExp(`^(${TYPES_RE})(\\([^)]+\\))?: .+`);
const BRANCH_RE = new RegExp(`^(${TYPES_RE})/(?:\\d+-)?[a-z0-9]+(?:-[a-z0-9]+)*$`);
// 长驻/集成分支是一次性的例外，不是随手命名，免检
const LONG_LIVED = new Set(['main','master','dev','develop','development','staging','stage','release','production','prod','gh-pages','next']);

const problems = [];

// 1) 分支名：head 分支必须 <type>/<slug>，杜绝随手命名
let branchOk = true;
if (headRef && !isBot && !LONG_LIVED.has(headRef) && !labels.includes('allow-branch-name')) {
  const desc = headRef.split('/').slice(1).join('/'); // type/ 之后的部分
  if (!BRANCH_RE.test(headRef)) {
    branchOk = false;
    problems.push(`分支名不合规：${headRef}（应为 <type>/<slug>，type ∈ ${TYPES.join('/')}，slug 全小写 kebab，可带 issue 号前缀，如 feat/123-login-oauth）`);
  } else if (desc.length < 2 || desc.length > 50) {
    branchOk = false;
    problems.push(`分支描述长度不合规：${headRef}（type/ 之后应为 2–50 个字符）`);
  }
}

// 2) 版本号：常见版本文件，只能由发布流程改
const VF = ['package.json','pom.xml','Cargo.toml','pyproject.toml','VERSION','gradle.properties'];
for (const f of VF) {
  const a = show(f), b = read(f);
  if (!a || !b) continue;
  const pick = (s) => (s.match(/["']?version["']?\s*[=:]\s*["']?([^"'\s<]+)/i) || [])[1] || '';
  if (pick(a) && pick(b) && pick(a) !== pick(b) && !isBot) problems.push(f + ' 版本被改：' + pick(a) + ' → ' + pick(b));
}

// 3) 删除文件：需 label 放行
if (deleted.length && !labels.includes('allow-deletions')) problems.push('删除 ' + deleted.length + ' 个文件（需 label allow-deletions）');

// 4) PR 标题：Conventional Commits
if (env.PR_TITLE && !TITLE_RE.test(env.PR_TITLE)) problems.push('PR 标题不合规：' + env.PR_TITLE);

// 5) 多提交 PR 的标题不能照抄任一条 commit subject：squash 会拿它当最终 title
// 注意：pull_request 检出的是合成 merge commit，统计 subject 必须排除 merge，否则单提交 PR 会被误判「照抄」
const subjects = git('log', '--no-merges', '--format=%s', B + '..HEAD').trim().split('\n').filter(Boolean);
if (subjects.length > 1 && env.PR_TITLE && subjects.includes(env.PR_TITLE.trim())) problems.push('PR 标题照抄了单条 commit：' + env.PR_TITLE + '（多提交 PR 请写覆盖全部改动的聚合标题）');

// 6) 外部贡献越界：只允许 plugins/examples/docs
if (actor && actor !== owner && !isBot) {
  const bad = changed.filter((f) => !/^(plugins\/|examples\/|docs\/)/.test(f));
  if (bad.length) problems.push('外部贡献越界：' + bad.slice(0,10).join(', '));
}
const lines = ['### 本次 PR 变更影响','', '- 分支：' + (headRef || '(未知)') + (branchOk ? '' : '（不合规）'), '- 改动文件：' + changed.length, '- 删除文件：' + deleted.length];
if (deleted.length) lines.push('', '删除的文件：', ...deleted.slice(0,30).map((f) => '- ' + f));
if (problems.length) lines.push('', '**硬门禁未通过：**', ...problems.map((p) => '- ' + p));
const text = lines.join('\n'); fs.writeFileSync('/tmp/pr-guard-summary.md', text); console.log(text);
if (problems.length) { for (const p of problems) console.error('::error::' + p); process.exit(1); }
console.log('\n✔ 硬门禁通过');
