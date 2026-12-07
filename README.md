# AI 帖子分析师

刷 X、小红书时，点一下帖子旁的 **✦**，让它把这条帖子和评论区读给你听：说了什么、靠不靠谱、评论区在吵什么、你接下来该怎么办。用你自己机器上的模型，数据不出本机。

![平台](https://img.shields.io/badge/平台-X%20%2F%20小红书%20%2F%20通用网页-7c5cff) ![AI](https://img.shields.io/badge/AI-本机%20magpie-7c5cff) · [English](README.en.md)

## 亮点

- **点 ✦ 就分析**：帖子正文、评论区、对话上下文、图片一起交给模型，不用你复制粘贴。
- **不替你下结论**：可核查的说法按四档标注——页内已证实 / 页内无证据 / 与页内矛盾 / 无法判断。
- **评论也能单独分析**：点某条评论的 ✦，自动带上它回复的帖子、同层讨论、它引用的原帖，不再是断章取义。
- **后台跑，不打断你**：点完接着刷，跑完只在角标提示，不弹窗、不抢焦点。
- **数据在本机**：只连你本机的 magpie 网关，不传页面 Cookie。

## 安装

需要先装 [Tampermonkey](https://www.tampermonkey.net/)，并在本机跑着 [magpie](https://github.com/ponderstone/magpie) 网关。

1. **装 Tampermonkey**：[Chrome](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo) · [Edge](https://microsoftedge.microsoft.com/addons/detail/tampermonkey/iikmkjmpaadaobahmlepeloendndfphd) · [Firefox](https://addons.mozilla.org/firefox/addon/tampermonkey/) · [Safari](https://apps.apple.com/app/tampermonkey/id1482490089)
2. **装脚本**：打开 `tampermonkey/ai-post-analyst.user.js`，Tampermonkey 弹页点「安装」。
   更新：再打开同一文件 → 点页面下方「更新」→ 刷新帖子页。
3. **起网关**：`magpie serve --web=127.0.0.1:3430`（或直接开 magpie 应用）。
4. **开始用**：打开帖子页，鼠标移到帖子右上角，点 **✦**。

想让结果边生成边显示（流式），到 magpie → Gateway 建一个 key，填进脚本「设置 → 网关密钥」；不填也能用，只是整段生成完才显示。

## 使用

- 点**主帖**的 ✦：分析这条帖子 + 评论区。
- 点**某条评论**的 ✦：分析这条评论，并带上它回复的帖子、同层讨论、它引用的原帖。
- 结果在浮层里生成；可以复制、导出，或对结果继续追问。
- 分析中图标是 ⟳，完成变 ✓；状态跨刷新、跨标签页保留。

## 要求

- Tampermonkey
- 本机运行 magpie 网关（默认 `127.0.0.1:3430`）

## 许可证

MIT
