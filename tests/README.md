# 验收测试

不依赖油猴安装就能跑完整链路的验收夹具。

## 用法

1. 起一个本地服务（目录要包含 `fixture.js`）：

```bash
cd tests
python3 -m http.server 8899 --bind 127.0.0.1
```

2. 打开 `http://127.0.0.1:8899/fixture-page.html`

3. 把脚本注入该页（手动注入时 GM 通道不可用，走 fetch 通道，
   需要在 magpie 白名单里加上 `http://127.0.0.1:8899`）

4. `fixture.js` 里是**从真实 X 页面导出的抓取结果**（已脱敏：
   账号 handle、作者名、图片 URL 全部替换成测试数据），
   `hook.js` 让脚本的 Capture 直接用它，从而在 http 页面上
   复现「抓取 → 拼 prompt → 调本机 magpie → 流式渲染」全链路。

## 夹具的脱敏说明

夹具保留了**真实帖子的正文结构与长度**（事实核查功能需要真实的、
有具体数字和断言的文本才能测出效果），但把可识别的身份全部抹掉：

| 原始 | 夹具里 |
|---|---|
| `@gpboyer2`（你自己的账号） | `@demo_user` |
| 真实博主 handle（`LabSpeculation` 等） | `alpha_lab`、`beta_says` 等测试名 |
| 真实显示名（`投机实验室` 等） | `测试实验室` 等 |
| 真实图片 CDN URL | `https://example.invalid/media/placeholder.jpg` |

想换自己的夹具：按下面的方法重新导出，然后**再做一次同样的脱敏**。

## 重新生成夹具

在真实的 x.com 页面上注入脚本后执行：

```js
// 导出当前页面的真实抓取结果
var A = window.__apa;
var adapter = A.Adapter.get();
var cache = adapter.refreshUnits();
var root = cache.root;
window.__fx = {
  platform: 'x', url: location.href,
  account: adapter.currentAccount(),
  browserState: adapter.browserState(),
  post: root.data,
  comments: cache.units.filter(function (u) { return u !== root && !u.isQuoted; })
    .map(function (u) {
      return {
        id: u.id, author: u.data.author, handle: u.data.handle, text: u.data.text,
        likes: u.data.stats && u.data.stats.likes != null ? String(u.data.stats.likes) : '',
        time: u.data.createdAt, url: u.data.url, depth: u.depth, replies: []
      };
    }),
  focus: null, context: null,
  isConversation: /\/status\/\d+/.test(location.pathname)
};
```

把结果写成 `window.__APA_FIXTURE = {...};` 存成 `fixture.js` 即可。

⚠️ **导出后记得脱敏**再提交：至少替换 `account`、作者名/handle、图片 URL。
仓库里的夹具是脱敏过的，`tests/fixture.js` 就是范例。

## 验收记录

| 场景 | 入口 | 结果 |
|---|---|---|
| 详情页 · 评论区单条评论（带上下文） | 夹具 + 真实 magpie | 2718 字分析，9 行事实核查表 |
| 首页 · 主帖 | 夹具 + 真实 magpie | 3947 字分析，16 行事实核查表 |
| 详情页 · 主帖 | 夹具 + 真实 magpie | 4484 字分析，14 行事实核查表 |
| X 真实页面抓取 | 注入真实页 | 账号/时间/互动数/评论/引用帖 全对 |
| 小红书真实页面抓取 | 注入真实页 | 标题/正文/作者/点赞93/收藏29/评论14 |
