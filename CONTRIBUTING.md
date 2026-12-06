# 参与贡献

感谢你愿意改。

## 提 issue

**最有价值的反馈是「某个站点的 ✦ 按钮不出现」** —— 因为这说明该站点的 DOM 结构和适配器对不上，
而修好它对所有人都有用。

提 issue 时请附上：

1. **站点 URL**（如果是 X 的帖子，贴那个 `/status/<id>` 链接）
2. **浏览器与版本**（Chrome 123 / Firefox 130 …）
3. **油猴脚本版本**（页面左下角角标上的 `AI分析 v2026.x.xxx`）
4. **现象**：按钮没出现 / 出现但抓不到内容 / 抓到的内容不对 / 报什么错
5. 如果能截图，附一张

不需要贴你的账号信息、Cookie 或任何 token。

## 改代码

```bash
git clone https://github.com/gpboyer2/ai-post-analyst.git
cd ai-post-analyst
```

改完记得自检：

```bash
node --check tampermonkey/ai-post-analyst.user.js
```

## 提交前检查（pre-commit）

装上钩子后，每次 `git commit` 会自动跑 6 项检查，不通过就拦下提交：

```bash
node scripts/ensure-githooks.mjs    # 装一次即可（写 core.hooksPath）
```

| 检查 | 管什么 |
|---|---|
| `precommit-format-staged.sh` | 暂存区是不是最新的（有没有漏 `git add`） |
| `check-comment-limit.mjs` | 注释块行数：文件头 ≤12、函数 ≤8、普通 ≤3；只写作用不写「为什么」 |
| `check-md-filler.mjs` | md 里的 AI 套话（删掉后句子不变的填充词） |
| `check-layout.mjs` | 目录与文件是否落在 `docs/agents/LAYOUT.md` 登记范围内 |
| `check-file-length.mjs` | 单文件行数：油猴脚本只许变短不许变长 |
| `check-delegate-wrapper.mjs` | 单行转手函数（`function f(v){ return g(v); }` 一律视为垃圾包装） |

想看全仓存量情况，加 `--all`：

```bash
node scripts/check-comment-limit.mjs --all
node scripts/check-file-length.mjs --all
```

临时跳过（不推荐）：`git commit --no-verify`。

## 两条硬约束

1. **油猴脚本是单文件交付**（油猴只加载一个入口，拆不开）。
   `scripts/file-length-baseline.json` 记着它的当前行数，**只许变短**。
   加功能时把逻辑并进既有模块，别再加新层。

2. **目录与文件放哪里，由 `docs/agents/LAYOUT.md` 说了算**。
   新增顶层目录前先把条目写进那张目录树，否则提交会被拦。

提交信息沿用这个格式：

```
fix(平台): 一句话说清楚改了什么

**主要做了哪些事：**
{}

**为什么要这样做：**
{}
```

改完**记得把 `@version` 往上加一位** —— 油猴靠它识别更新，用户才能收到新版本。
版本号建议 `2026.<月>.<日>.<序号>`，例如 `2026.12.0612`。

## 加一个新站点

适配器在 `tampermonkey/ai-post-analyst.user.js` 里，按平台分：

- `XAdapter` —— X / Twitter
- `XhsAdapter` —— 小红书
- `GenericAdapter` —— 兜底

一个适配器要提供这些方法：

| 方法 | 干什么 |
|---|---|
| `currentAccount()` | 当前登录账号的 handle（**只返回 handle，绝不返回 cookie**） |
| `browserState()` | 登录状态、界面语言这类环境描述 |
| `parse(focusEl)` | 解析当前页，返回 `{post, comments, focus, context, isConversation}` |
| `refreshUnits()` | 列出页面上可分析的单元，给 ✦ 按钮用 |

`parse()` 的约定：

- `focus` 是用户点了哪个单元（没有就是 `null`）
- `context` 带上它回复的东西、同一层的其他讨论
- `isConversation` 区分「对话页（有评论区上下文）」和「时间线页（其他帖子不是评论）」——
  **这个必须分对**，否则模型会把别的帖子当成评论来总结

新站点记得在 `CONFIG.SEL` 里加选择器，并在 `detectPlatform()` 里加 host 映射。

## 加一个新动作

比如「导出成飞书文档」这类，在 `UI` 里加按钮、`Exporter` 里加格式就行。

## 数据与隐私的红线

这个项目的核心承诺是**数据不出本机**。改动时请守住：

- 唯一的对外请求必须是 `127.0.0.1`（本机 magpie 网关）
- **永远不要把 cookie、token、session 之类的凭据放进 prompt**
- 不要加任何云端 API 兜底
- 引用链接只做推断，并明确标注「打开该链接才能确认」

## 许可

贡献的代码以 MIT 许可发布。
