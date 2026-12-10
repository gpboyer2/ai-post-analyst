#!/usr/bin/env node
/** 通用合并门禁：删除文件 / 版本号 / PR 标题 / 聚合标题 / 外部越界。 */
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
const isBot = /\[bot\]$/i.test(actor) || /release-please/i.test(actor) || /release-please/i.test(env.HEAD_REF || '');
const problems = [];
// 版本号：常见版本文件，只能由发布流程改
const VF = ['package.json','pom.xml','Cargo.toml','pyproject.toml','VERSION','gradle.properties'];
for (const f of VF) {
  const a = show(f), b = read(f);
  if (!a || !b) continue;
  const pick = (s) => (s.match(/["']?version["']?\s*[=:]\s*["']?([^"'\s<]+)/i) || [])[1] || '';
  if (pick(a) && pick(b) && pick(a) !== pick(b) && !isBot) problems.push(f + ' 版本被改：' + pick(a) + ' → ' + pick(b));
}
if (deleted.length && !labels.includes('allow-deletions')) problems.push('删除 ' + deleted.length + ' 个文件（需 label allow-deletions）');
if (env.PR_TITLE && !/^(feat|fix|refactor|docs|chore|test|perf|build|ci|style)(\([^)]+\))?: .+/.test(env.PR_TITLE)) problems.push('PR 标题不合规：' + env.PR_TITLE);
// 多提交 PR 的标题不能照抄任一条 commit subject：squash 会拿它当最终 title
const subjects = git('log', '--format=%s', B + '..HEAD').trim().split('\n').filter(Boolean);
if (subjects.length > 1 && env.PR_TITLE && subjects.includes(env.PR_TITLE.trim())) problems.push('PR 标题照抄了单条 commit：' + env.PR_TITLE + '（多提交 PR 请写覆盖全部改动的聚合标题）');
if (actor && actor !== owner && !isBot) {
  const bad = changed.filter((f) => !/^(plugins\/|examples\/|docs\/)/.test(f));
  if (bad.length) problems.push('外部贡献越界：' + bad.slice(0,10).join(', '));
}
const lines = ['### 本次 PR 变更影响','', '- 改动文件：' + changed.length, '- 删除文件：' + deleted.length];
if (deleted.length) lines.push('', '删除的文件：', ...deleted.slice(0,30).map((f) => '- ' + f));
if (problems.length) lines.push('', '**硬门禁未通过：**', ...problems.map((p) => '- ' + p));
const text = lines.join('\n'); fs.writeFileSync('/tmp/pr-guard-summary.md', text); console.log(text);
if (problems.length) { for (const p of problems) console.error('::error::' + p); process.exit(1); }
console.log('\n✔ 硬门禁通过');
