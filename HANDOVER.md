# 交接说明 · AI 帖子分析师

给接手的人。读完这一份就能接上，不用翻聊天记录。

---

## 项目

`/Users/peng/Desktop/Project/ai-post-analyst`

油猴脚本，把帖子（X / 小红书 / 通用网页）连同评论区交给**本机** magpie 网关分析：
总结 + 评论区洞察 + 事实核查表（四档判定），可后台并发、可按天分组、可导出当前结果。

数据只打 `127.0.0.1:3430`，Cookie 一个字节都不外传。

- 脚本：`tampermonkey/ai-post-analyst.user.js`（约 5800 行）
- 文档：`README.md`（中文）/ `README.en.md`（英文）
- 远程：`https://github.com/gpboyer2/ai-post-analyst`（MIT，main 分支）

---

## 第一件事：把油猴更新到最新版

**本地文件已经是最新的 `v2026.12.0648`，但用户浏览器里装的是 `v2026.12.0634`**（差本轮 UI 对齐与目录整合修复）。

更新流程（**不要自己发明别的路子**）：

```bash
# 1. 用 file:// 打开脚本（新开标签，别动用户当前标签）
osascript -e 'tell application id "com.google.Chrome" to tell window 1 to make new tab with properties {URL:"file:///Users/peng/Desktop/Project/ai-post-analyst/tampermonkey/ai-post-analyst.user.js"}'

# 2. 等几秒 → 油猴弹「更新用户脚本」框 → 点「更新」
#    可以用 JS 注入点（chrome-extension:// 页面允许注入）：
#    <input type="button" value="更新" class="button install">   ← 文本在 value 上
```

**关键**：
- **用户很可能自己就点了安装按钮**。打开脚本页后如果没看到弹框，**别急着换 URL/文件名**——
  多半是用户点完了。**判断有没有更新成功只看两件事**：
  1. 目标网页上的版本号变没变（脚本左下角有常驻版本角标 `AI分析 v2026.12.0648`）
  2. URL 变没变（`file://` → `chrome-extension://.../ask.html` 说明弹了框）
- **别用「扫标签页找 ask.html」判断装没装上** —— 弹框会自动关闭，扫不到是常态。
- 确认版本的办法：**刷新目标页面，读左下角角标的版本号**。

### 油猴扩展崩了怎么办

症状：所有 `chrome-extension://` 页面变成 Chrome 错误页、脚本停止注入、装什么都不弹框。

修法（不用重启 Chrome、不动用户标签）：
1. `chrome://extensions/?id=dhdgffkkebhmkfjojejmpbldmpobfkfo`
2. AX 找到开关复选框（名字形如「开启，扩展程序已启用」），`click` 两次 —— 关掉再打开
3. 扩展页随后恢复正常

---

## 血泪教训（这几条都是踩过的）

### 1. 死循环会把浏览器卡死

`Worker.pump()` 曾经用 `while` + `nextQueued()` 启任务。状态更新是**异步**的，
此刻队列里 `status` 还没变 `running`，`nextQueued()` 反复返回同一条；
`active` 用同一个 id 作 key，长度不增长 → **while 无限转，页面直接卡死**。

> **「读-改-写」类的循环，一律用快照遍历，不要 while 反复重读。**
> 状态更新如果是异步的，while 里的条件判断会用到**过期状态**。

### 2. 并发提交时「读-改-写」互相覆盖

用户可能一口气点好几条。几个写操作几乎同时发生，各自「读旧值 → 改 → 写回」，
后写的把先写的抹掉 —— 只有第一条进得去队列。

修法（已在代码里）：所有写排成一条链。

```js
_writeChain: Promise.resolve(),
_serial(fn) {
  const next = this._writeChain.then(fn, fn);
  this._writeChain = next.then(() => {}, () => {});
  return next;
}
```

⚠️ `_serial` 内部**不能再调 `_serial`**（自死锁）。
`put` / `update` / `enqueue` 各自把整个「读-改-写」放进一次 `_serial`。

### 3. 状态回写别从 DOM 反查标识

按钮是单元的**子节点**，从单元往上 `closest('.apa-mark')` 找不到。
标识要从调用链一路传下去：`Marks.onClick` → `analyzeThis(unit.el, unit.id)` → `Capture.run(focusEl, unitId)`。

### 4. 下滚是全局副作用，不能并发

`scrollForComments` 会滚页面 —— 两个抓取同时滚会互相把页面滚回去。
现在只有小红书会滚（X 的评论一次就渲染全了，滚反而会拉出推荐流），
且只在需要滚时才加锁。

### 5. Chrome 的 Space 问题

跨 Space 的坐标点击（`click at`、`CGEvent`）**打不到油猴更新框**。
但 `chrome-extension://` 页面**可以注入 JS** —— 这是唯一的可靠路子。

### 6. 截图在 macOS 上不可靠

`screencapture` 截 Chrome 窗口只得到桌面壁纸；`CGWindowListCreateImage` 已失效；
`ScreenCaptureKit` 需要屏幕录制授权。
**优先读 AX 树或注入 JS 读 DOM，最后才考虑截图。**

---

## 当前实现状态

| 功能 | 状态 |
|---|---|
| 点 ✦ 抓快照 → 分析（可并发，默认 3 条） | ✅ |
| 分析完成/失败 → ✦ 图标状态变化（不弹窗） | ✅ |
| ✦ 五种状态图标（未分析✦/准备中◔/分析中⟳/已分析✓/失败!） | ✅ |
| 状态跨刷新、跨标签页保留 | ✅ |
| 面板左栏目录树（天 → 帖子），已读/未读 | ✅ |
| 分析全程实时可见（思考链 + 正文边跑边出） | ✅ |
| 分析结果 = 正文 + 评论追问（带原文与原分析） | ✅ |
| 引用链递归深挖（syndication 接口，最多 5 层） | ✅ |
| 代码分层：Utils（工具）+ AdapterBase（适配器契约）+ KeyValue（键值仓储） | ✅ |
| X 长文（Article）正文挖取（同源 iframe） | ✅（选择器已修，未拿到真实长文样本复验） |
| 按天目录、导出当前结果（MD） | ✅ |
| 提示词预设管理（新建/切换/复制/删除/改名） | ✅ |
| 配色跟随系统浅色/深色 | ✅ |
| X 适配（主帖/评论带上下文） | ✅ |
| 小红书适配（首页卡片/详情页/评论） | ✅ |
| 通用网页适配 | ⚠️ 未做真实验收 |

**范围边界**（用户明确划过，见代码头部声明与 README「这个脚本的边界」）：
做「点一下就分析（每条只分析一次）+ 小通知 + 按天目录 + 分析结果正文与评论追问 + 导出当前结果」；
**不做**「化为己有」「替用户写稿」「生成草稿提纲」「代用户表达观点」。

---

## 待办

1. **装 0648 到用户浏览器**（见上）
2. **并发体验还要收尾**：
   - 4 连点现在能进 4 条队列 ✓，但按钮状态要等 `Status.set` 完成后才刷新（0633 修过 unitId 传递，0648 需复验）
   - 面板打开时会自动切到「分析结果」页 —— 如果用户只想「点了就走」，去掉 `analyzeThis` 里的 `this.watchAnalysis(entry.id)` 即可（实时能力还在，只是不自动弹面板）
3. **通用网页适配器**没做真实验收
4. **脚本已经 5800 行**，建议拆成多文件（适配器 / UI / 核心），否则每次改都要重装 230KB

---

## 本机环境

- magpie：`127.0.0.1:3430`，key 在 `~/.config/magpie/settings.json` 的 `lanKey`
- magpie 网页白名单（`settings.json` → `corsOrigins`）：已含 `https://x.com`、`https://www.xiaohongshu.com`
- 装脚本用的本地服务：`/tmp/tm-dist` 起 `python3 -m http.server 8899 --bind 127.0.0.1`（只用于 http 源的安装入口）

## 不要做的事

- ❌ 不要动用户正在看的标签页（`set URL of active tab` / `reload` / `close` 都不行）
  —— 要用就**新开标签**
- ❌ 不要自己发明更新油猴的流程（见上面「第一件事」）
- ❌ 不要引入「后台」这个概念到用户界面（那是实现细节）
- ❌ 不要让分析请求离开 `127.0.0.1`
