# 目录布局规则（ai-post-analyst）

本文件是 ai-post-analyst 的目录地图，`scripts/check-layout.mjs` 只认这里的目录树。
根目录只放工程配置与说明；新增顶层目录前，先把条目写进下面的目录树，否则提交会被拦。

## 一、目录地图（唯一权威 · 白名单）

```text
ai-post-analyst/
├── docs/
│   └── agents/
├── scripts/
│   └── utils/
├── tampermonkey/
├── tests/
├── .debug/
├── .github/
│   └── ISSUE_TEMPLATE/
├── .githooks/
```

登记深度到二级目录。本项目没有前端的多级业务目录，三级目录不在检查范围。

以下目录由工具生成或本地使用、已在 .gitignore 覆盖，不参与检查，也不进目录树：
`.debug`、`node_modules`、`dist`、`build`。

## 二、想干的事 → 放哪

| 想干的事 | 已登记位置 |
|---|---|
| 油猴脚本本体（唯一可发布产物） | `tampermonkey/` |
| 验收夹具与说明 | `tests/` |
| 一次性检查器 | `scripts/` |
| 检查器共用的 git、遍历与输出 | `scripts/utils/` |
| 工程规则文档 | `docs/agents/` |
| 排查证据台账（本地，不提交） | `.debug/` |
| issue 模板 | `.github/ISSUE_TEMPLATE/` |
| git hook | `.githooks/` |

## 三、禁令

- 根目录不放业务代码、文档、图片、一次性试验；只允许工程配置文件、`README.md`、`README.en.md`、`HANDOVER.md`、`CONTRIBUTING.md`、`LICENSE`。
- 不为同一用途另起近义目录（`img/`、`images/`、`docs2/`、`tmp2/` 之类），用途已有登记位置就放过去。
- 文件名不带空格，不出现 `v2`、`new`、`old`、`final`、`copy`、`副本`、`备份` 这类第二版命名；要改就改原文件。
- 图片只放在 `docs/assets/`，其余位置的图片会被拦。
- 检查器共用的 git 查询、目录遍历、输出与退出码放 `scripts/utils/`，各检查器只留自己的规则，不再复制一份实现。

## 四、本项目的特殊约定

- **只有一个可发布文件**：`tampermonkey/ai-post-analyst.user.js`。它是油猴脚本，不能拆成多个文件（油猴只加载一个入口），因此行数检查对它按存量基线管理，只许变短。
- **没有 eslint / prettier**：格式化环节对本项目不适用，`precommit-format-staged.sh` 只做暂存区一致性检查（有没有漏暂存），不做自动改写。
- **文档是中英双份**：`README.md` 与 `README.en.md` 内容对应，改一处要同步另一处。
