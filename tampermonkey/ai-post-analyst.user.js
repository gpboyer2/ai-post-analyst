// ==UserScript==
// @name         [AI分析] 帖子深读 · 总结 + 评论区洞察 + 事实核查
// @namespace    http://tampermonkey.net/
// @version      2026.12.0633
// @description  在任意帖子页（X / 小红书 / 通用网页）一键调用本机 magpie 网关的 group/vigorously-ai 路由组，对当前帖子正文与评论区做总结、归纳与事实核查；支持流式输出、对抗式复核、结果导出
// @author       peng
// @match        https://x.com/*
// @match        https://twitter.com/*
// @match        https://www.xiaohongshu.com/*
// @match        https://xiaohongshu.com/*
// @match        https://*.xiaohongshu.com/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @connect      localhost
// @run-at       document-idle
// @noframes
// @homepageURL  https://github.com/gpboyer2/ai-post-analyst
// @supportURL   https://github.com/gpboyer2/ai-post-analyst/issues
// @updateURL    https://raw.githubusercontent.com/gpboyer2/ai-post-analyst/main/tampermonkey/ai-post-analyst.user.js
// @downloadURL  https://raw.githubusercontent.com/gpboyer2/ai-post-analyst/main/tampermonkey/ai-post-analyst.user.js
// ==/UserScript==

/*
 * AI 帖子分析师
 *
 * ── 这个脚本做什么、不做什么 ─────────────────────────────────────
 *
 * 做：
 *   1. 点一下就分析  点一条帖子或一条评论 → 抓快照 → 开始分析（可并发多条）
 *   2. 小通知     分析完成/失败，右下角一个安静的角标
 *   3. 按天分组   每一天一块，条目按天归类
 *   4. 汇总       把当天的条目汇成一份清单（清单 / 需留意的说法 / 矛盾 / 缺口）
 *   5. 导出       当天 Markdown、全部 Markdown、JSON
 *
 * 关于「后台」：
 *   用户逛着帖、到处看，不可能一直开着弹窗。所以分析必须能在
 *   用户不看的时候自己跑完 —— 但这是**实现细节**，不是用户概念。
 *   用户界面里不出现「丢进后台」这种词，用户只需要知道：
 *   *我点了，它在分析；出结果了提醒我，想看就看。*
 *
 * 不做（明确划出范围）：
 *   · 不把一天的内容「化为己有」
 *   · 不替用户写成可发布的帖子
 *   · 不生成草稿、提纲、选题建议
 *   · 不代用户表达观点
 *
 * 汇总只是「把当天的东西摆在一起看」和「导出成一份 Markdown」，
 * 到此为止。写不写、发不发，是用户自己的事。
 * ────────────────────────────────────────────────────────────────

 * ---------------------------------------------------------------------------
 * 骨架照抄 x-bookmark-vault 的分层：工具层 ← 抓取层 ← 网关层 ← 提示词层 ← UI 层。
 *
 * 与 x-bookmark-vault 的关键差异：
 *   1. x-bookmark-vault 是「把帖子存下来」，本脚本是「当场把帖子读给 AI 听」。
 *   2. 数据不出本机：AI 请求打的是本机 magpie 网关（127.0.0.1:3430），
 *      不经过任何云厂商，也不上传页面 Cookie。
 *   3. 身份线索只传「当前登录账号的 handle」，绝不把 Cookie 明文塞进 prompt
 *      —— 等价效果，不制造凭据泄露面。
 *   4. 「要求进行验证」不是提示词里的一句空话：分析结果里强制带一张
 *      事实核查表（主张 / 页内证据 / 判定 / 待核验动作），另外还有一个
 *      独立的「对抗式复核」按钮，让模型扮演反方去打自己的脸。
 */

(function () {
  'use strict';

  // ==================================================================
  // 0. 运行环境守卫
  // ==================================================================
  const SUPPORTED = [
    { host: 'x.com', platform: 'x' },
    { host: 'twitter.com', platform: 'x' },
    { host: 'xiaohongshu.com', platform: 'xhs' }
  ];

  function detectPlatform() {
    const host = String(location.hostname || '').toLowerCase();
    if (location.protocol !== 'http:' && location.protocol !== 'https:') {
      return null;
    }
    for (const item of SUPPORTED) {
      if (host === item.host || host.endsWith('.' + item.host)) {
        return item.platform;
      }
    }
    // 其余站点走通用适配器：只要页面上有 <article> 或明显正文块就能用
    return 'generic';
  }

  const PLATFORM = detectPlatform();
  if (!PLATFORM) {
    return;
  }

  // ==================================================================
  // 1. 全局配置
  // ==================================================================
  const CONFIG = {
    VERSION: '2026.12.0633',
    DEBUG: false,

    // ---- 本机 AI 网关（magpie，OpenAI 兼容）----
    GATEWAY: {
      base: 'http://127.0.0.1:3430',
      // 网关密钥。magpie 在「Gateway → Gateway keys」里创建。
      // 留空也能跑（本机回环调用 magpie 不强制带 key），但带上更稳。
      // 密钥由用户在「设置」里填，不写死在脚本里。
      key: '',
      model: 'group/vigorously-ai',
      timeout: 300000,
      // 思考型模型会把大量 token 花在 reasoning 上再写正文，
      // token 给太少会出现「想了半天、什么都没说」。给足。
      maxTokens: 32000,
      // 思考强度：minimal / low / medium / high / max。
      // 默认 low：实测 high 会把 7 万字符全花在思考上、正文被截断，
      // low 则是「想清楚但别磨蹭」，正文完整落地。
      reasoningEffort: 'low'
    },

    // ---- 抓取上限 ----
    MAX_COMMENTS: 80,
    /** 同时分析几条。用户逛着帖可能一口气点三四条，不该排队等 */
    MAX_CONCURRENT: 3,        // 送进 prompt 的评论条数上限
    MAX_COMMENT_CHARS: 600,   // 单条评论最多多少字
    MAX_POST_CHARS: 12000,    // 主帖正文最多多少字
    AUTO_SCROLL_COMMENTS: 3, // 自动下滚几次以加载更多评论

    // ---- 图片 ----
    // 图片要真正送给模型看：拉成 data: URL 放进 image_url 块。
    ANALYZE_IMAGES: true,     // 是否把图片内容交给模型分析
    MAX_IMAGES: 4,            // 一次最多送几张图
    MAX_IMAGE_BYTES: 3 * 1024 * 1024, // 单张图的字节上限（超过就换小图）
    IMAGE_FETCH_TIMEOUT: 20000,

    // ---- 平台选择器（改版只改这里）----
    SEL: {
      x: {
        article: 'article',
        text: 'div[dir="auto"][lang], div[dir="auto"][class*="whitespace-pre-wrap"]',
        avatar: 'img[alt^="@"]',
        statusLink: 'a[href*="/status/"]',
        group: '[role="group"][aria-label]',
        time: 'time[datetime]',
        verified: '[data-testid="icon-verified"], svg[aria-label="认证账号"]'
      },
      xhs: {
        container: '#noteContainer, .note-container',
        title: '#noteContainer .title, .note-container .title',
        desc: '#noteContainer .desc, .note-container .desc',
        author: '#noteContainer .author-wrapper, .note-container .author-wrapper',
        authorName: '#noteContainer .author-wrapper .name, .note-container .author-wrapper .name',
        authorId: '#noteContainer .author-container .author-wrapper span, .note-container .author-wrapper span',
        engage: '#noteContainer .engage-bar, .note-container .engage-bar',
        comment: '.comment-item',
        card: 'section.note-item, .note-item, .feeds-page .note-item',
        cardTitle: '.title, .footer .title, .card-title',
        cardAuthor: '.author .name, .author-wrapper .name, .name',
        cardCover: 'img',
        commentName: '.comment-item .name, .comment-item .author .name',
        commentContent: '.comment-item .content, .comment-item .content .note-text',
        commentLike: '.comment-item .like-wrapper .count, .comment-item .count',
        commentReply: '.comment-item .reply-container .content',
        time: '.comment-item .date, .comment-item .date .date-time'
      },
      generic: {
        article: 'article',
        text: 'p, h1, h2, h3, li, blockquote',
        comment: '.comment, .reply, .comment-item, [class*="comment"]'
      }
    },

    // ---- 提示词（用户可改，写进设置里）----
    PROMPT: {
      system: [
        '你是一名严谨的社交媒体帖子分析师，服务对象是一个每天刷大量帖子、需要快速判断「这条值不值得信、值不值得跟」的人。',
        '',
        '工作要求：',
        '1. 只依据我给你的「帖子内容」和「评论区内容」作判断，不要引入你记忆里的其它信息来补充事实。',
        '2. 区分三类信息：作者自己说的（主张）、评论区里的（他人反应）、你推断的（推断）。三者不可混为一谈。',
        '3. 评论区不是真理。多数人会附和，少数人会反驳——请同时报告共识与分歧，注明分歧的强度。',
        '4. 涉及数字、时间、因果、收益、预测、名人言论等可核查的陈述时，必须逐条列入「事实核查表」，并明确指出页内是否给出了证据。',
        '5. 页内没有证据不等于陈述为假。判定用「页内已证实 / 页内无证据 / 与页内信息矛盾 / 无法判断」四档，不要编造结论。',
        '6. 若作者在推销（课程、群、信号、代投、带单），或评论区有托儿迹象、诱导私域导流，必须点名指出。',
        '7. 若帖子有明显反讽、玩笑、钓鱼、引用他人内容等语境线索，先识别语境再评价，不要被表面文本带偏。',
        '8. 用中文输出。语气直接，不要客套，不要重复原文。'
      ].join('\n'),

      user: [
        '请基于下面的材料做一次完整的分析。当前模式：{{mode}}。',
        '',
        '## 当前浏览状态',
        '- 页面平台：{{platform}}',
        '- 页面地址：{{url}}',
        '- 当前登录账号：{{account}}',
        '- 浏览状态：{{browserState}}',
        '',
        '## 帖子内容',
        '{{post}}',
        '',
        '{{focusContext}}',
        '{{commentsTitle}}',
        '{{comments}}',
        '',
        '## 输出格式',
        '请严格按以下结构输出（Markdown）：',
        '',
        '### 一句话结论',
        '{{conclusionHint}}',
        '',
        '### 内容总结',
        '{{summaryHint}}',
        '',
        '{{insightTitle}}',
        '- **主流反应**：观众普遍怎么想',
        '- **有价值的反对意见**：具体是谁、说了什么、有什么依据',
        '- **可疑信号**：刷屏话术、无依据断言、导流、托儿迹象等',
        '- **情绪与分歧强度**：用一句话概括',
        '',
        '### 引用链接核查',
        '{{linksHint}}',
        '',
        '### 事实核查表',
        '用 Markdown 表格，一行一条可核查陈述：',
        '',
        '| # | 陈述 | 页内证据 | 判定 | 建议核验动作 |',
        '|---|------|----------|------|--------------|',
        '',
        '判定取值只能是：页内已证实 / 页内无证据 / 与页内信息矛盾 / 无法判断。',
        '「建议核验动作」写具体怎么查（找哪个原始出处、搜什么关键词、去哪个页面）。',
        '若整条帖子没有可核查的硬陈述，写一行「本帖无可核查的硬陈述，仅为主观观点/情绪表达」并保留表格。',
        '',
        '### 风险与盲区',
        '{{riskHint}}',
        '',
        '### 给我的行动建议',
        '2-4 条，具体可执行。'
      ].join('\n'),

      verify: [
        '你刚才给出的分析，现在交给一个挑剔的审稿人来挑错。',
        '',
        '请扮演反方，逐条检查上一份分析里的每一个事实性陈述与判断，输出：',
        '',
        '### 复核结论',
        '一句话：这份分析是否可信，问题在哪。',
        '',
        '### 逐条挑错',
        '用表格：',
        '',
        '| 原文论断 | 问题类型 | 说明 | 更正 |',
        '|----------|----------|------|------|',
        '',
        '问题类型取值：事实错误 / 过度解读 / 证据不足 / 逻辑跳跃 / 忽略反证 / 无问题。',
        '',
        '### 被漏掉的东西',
        '原分析没有提到、但从材料里能看出来的关键信息（尤其是评论区里被忽略的高质量反驳）。',
        '',
        '### 最终裁定',
        '给出修正后的完整要点清单。',
        '',
        '只针对上一份分析，不要重新做一遍完整分析。'
      ].join('\n')
    },

    // ---- 行为开关 ----
    AUTO_FETCH_COMMENTS: true,  // 抓取时自动下滚加载评论
    KEEP_HISTORY: true,         // 本地保存历史分析
    HISTORY_MAX: 30,

    // ---- UI 自愈 ----
    // 站点会整块重渲染，✦ 按钮要定期重新挂上（毫秒）
    SWEEP_INTERVAL: 1500
  };

  const UI_STYLE_ID = 'apa-style';
  const FLOAT_ID = 'apa-float';
  const PANEL_ID = 'apa-panel-root';

  // ==================================================================
  // 2. 工具层
  // ==================================================================
  const Logger = {
    log() {
      if (CONFIG.DEBUG) {
        console.log('[AI分析]', ...arguments);
      }
    },
    warn() {
      if (CONFIG.DEBUG) {
        console.warn('[AI分析]', ...arguments);
      }
    },
    error() {
      console.error('[AI分析]', ...arguments);
    }
  };

  const Text = {
    escape(value) {
      return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      }[ch]));
    },
    cut(value, len) {
      const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
      return s.length > len ? s.slice(0, len) + '…' : s;
    },
    /** 去掉 X 正文里的 NBSP 与结尾短链 */
    clean(value) {
      return String(value == null ? '' : value)
        .replace(/\u00a0/g, ' ')
        .replace(/https:\/\/t\.co\/\w+\s*$/g, '')
        .trim();
    },
    /** 把长文本按段落切开并截断，避免 prompt 爆掉 */
    clip(value, len) {
      const s = String(value == null ? '' : value);
      return s.length > len ? s.slice(0, len) + '\n…（已截断）' : s;
    },
    /** 把「1.2万 / 3.4k / 12,345」这类计数文本还原成整数；解析不了返回 null */
    parseNum(raw) {
      const s = String(raw == null ? '' : raw).replace(/[,，\s]/g, '');
      const m = s.match(/^([\d.]+)(万|千|[kKmM])?$/);
      if (!m) {
        return null;
      }
      let n = parseFloat(m[1]);
      const unit = (m[2] || '').toLowerCase();
      if (unit === '万') {
        n *= 10000;
      } else if (unit === '千' || unit === 'k') {
        n *= 1000;
      } else if (unit === 'm') {
        n *= 1000000;
      }
      return isNaN(n) ? null : Math.round(n);
    },
    /** 统计中英文字符数 */
    count(value) {
      return String(value == null ? '' : value).length;
    }
  };

  const DOM = {
    create(tag, options) {
      const opts = options || {};
      const el = document.createElement(tag);
      if (opts.id) {
        el.id = opts.id;
      }
      if (opts.className) {
        el.className = opts.className;
      }
      if (opts.text != null) {
        el.textContent = String(opts.text);
      }
      if (opts.html != null) {
        el.innerHTML = String(opts.html);
      }
      if (opts.attrs) {
        Object.keys(opts.attrs).forEach(k => el.setAttribute(k, opts.attrs[k]));
      }
      if (opts.style) {
        Object.keys(opts.style).forEach(k => {
          try {
            el.style[k] = opts.style[k];
          } catch (error) {
            /* 忽略非法样式 */
          }
        });
      }
      return el;
    },
    on(el, type, handler, options) {
      if (el) {
        el.addEventListener(type, handler, options || false);
      }
    },
    closest(el, selector) {
      return el && el.closest ? el.closest(selector) : null;
    },
    /** 节点 → 纯文本 */
    text(el, options) {
      const opts = options || {};
      if (!el) {
        return '';
      }
      const clone = el.cloneNode(true);
      if (opts.drop) {
        clone.querySelectorAll(opts.drop).forEach(n => n.remove());
      }
      if (opts.stripMore) {
        clone.querySelectorAll('span, div, button').forEach(n => {
          const t = String(n.textContent || '').trim();
          if (t === '显示更多' || t === 'Show more' || t === '展开' || t === '更多') {
            n.remove();
          }
        });
      }
      const raw = opts.lines
        ? String(clone.innerText || clone.textContent || '')
        : String(clone.textContent || '');
      return raw.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    },
    /** 一次性插入样式表 */
    ensureStyle(id, css) {
      if (document.getElementById(id)) {
        return;
      }
      const style = document.createElement('style');
      style.id = id;
      style.textContent = css;
      (document.head || document.documentElement).appendChild(style);
    },
    /** 把面板挂到页面顶层，避免被站点的 CSS 影响 */
    mount(el) {
      (document.body || document.documentElement).appendChild(el);
      return el;
    },
    download(filename, text, mime) {
      const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = DOM.create('a', { attrs: { href: url, download: filename } });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
    }
  };

  // ---- 时间解析 ----
  const DateUtil = {
    /**
     * 解析 X / 小红书的时间文案。
     * 实测到的形态：
     *   "7:29 · 2026年11月20日"（主帖，带时钟与年份）
     *   "11月20日"（回复，年份省略）
     *   "21小时" / "3天" / "2分钟前"（相对时间）
     *   "2026-12-05"（ISO）
     * 所以不锚定开头，先找绝对日期，找不到再退回相对时间。
     */
    parseRel(text) {
      const s = String(text == null ? '' : text).trim();
      if (!s) {
        return 0;
      }
      const now = Date.now();

      // 绝对日期：2026年11月20日 / 2026-12-05 / 2026/12/05
      let m = s.match(/(\d{4})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})/);
      if (m) {
        return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0).getTime();
      }

      // 月日（无年份）：年份按「不晚于今天」推断，未来就是去年
      m = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
      if (m) {
        const y = new Date().getFullYear();
        let ts = new Date(y, Number(m[1]) - 1, Number(m[2]), 12, 0, 0).getTime();
        if (ts > now + 86400000) {
          ts = new Date(y - 1, Number(m[1]) - 1, Number(m[2]), 12, 0, 0).getTime();
        }
        return ts;
      }

      // 相对时间：只认"数字 + 单位"，且单位后面不能再跟数字（避免误吃"11月"）
      m = s.match(/(\d+)\s*秒/);
      if (m) {
        return now - Number(m[1]) * 1000;
      }
      m = s.match(/(\d+)\s*分钟/);
      if (m) {
        return now - Number(m[1]) * 60000;
      }
      m = s.match(/(\d+)\s*(?:小时|个小时)/);
      if (m) {
        return now - Number(m[1]) * 3600000;
      }
      m = s.match(/(\d+)\s*天/);
      if (m) {
        return now - Number(m[1]) * 86400000;
      }
      m = s.match(/(\d+)\s*(?:周|星期)/);
      if (m) {
        return now - Number(m[1]) * 7 * 86400000;
      }
      m = s.match(/(\d+)\s*个?月/);
      if (m) {
        return now - Number(m[1]) * 30 * 86400000;
      }
      return 0;
    },
    /** 时间戳 → "2026-12-05 14:30" */
    format(ts) {
      if (!ts) {
        return '';
      }
      const d = new Date(ts);
      const p = n => String(n).padStart(2, '0');
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }
  };

  // ---- URL 工具 ----
  const UrlUtil = {
    statusId(href) {
      const m = String(href || '').match(/\/status\/(\d+)/);
      return m ? m[1] : '';
    },
    handleFromHref(href) {
      const m = String(href || '').match(/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([^/?#]+)/)
        || String(href || '').match(/^\/([^/?#]+)/);
      if (!m) {
        return '';
      }
      const h = m[1];
      if (['home', 'explore', 'search', 'notifications', 'messages', 'settings', 'i'].indexOf(h) !== -1) {
        return '';
      }
      return h;
    }
  };

  // ---- 极简 Markdown 渲染（够用即可，不引外部库）----
  const Markdown = {
    render(src) {
      const text = String(src == null ? '' : src);
      const lines = text.split('\n');
      const out = [];
      let inTable = false;
      let inList = false;

      const inline = s => {
        let h = Text.escape(s);
        // 行内代码
        h = h.replace(/`([^`]+)`/g, '<code>$1</code>');
        // 粗体 / 斜体
        h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        h = h.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
        // 链接
        h = h.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>');
        // 裸链接
        h = h.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noreferrer noopener">$2</a>');
        return h;
      };

      const closeList = () => {
        if (inList) {
          out.push('</ul>');
          inList = false;
        }
      };
      const closeTable = () => {
        if (inTable) {
          out.push('</tbody></table>');
          inTable = false;
        }
      };

      for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const line = raw.replace(/\s+$/, '');

        // 表格
        if (/^\s*\|.*\|\s*$/.test(line)) {
          const cells = line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
          const isDivider = cells.every(c => /^:?-{2,}:?$/.test(c));
          if (isDivider) {
            continue;
          }
          if (!inTable) {
            closeList();
            out.push('<table><thead><tr>' + cells.map(c => '<th>' + inline(c) + '</th>').join('') + '</tr></thead><tbody>');
            inTable = true;
          } else {
            out.push('<tr>' + cells.map(c => '<td>' + inline(c) + '</td>').join('') + '</tr>');
          }
          continue;
        }
        closeTable();

        // 标题
        const h = line.match(/^(#{1,6})\s+(.*)$/);
        if (h) {
          closeList();
          const level = Math.min(6, h[1].length);
          out.push('<h' + level + '>' + inline(h[2]) + '</h' + level + '>');
          continue;
        }

        // 水平线
        if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
          closeList();
          out.push('<hr>');
          continue;
        }

        // 引用
        if (/^\s*>\s?(.*)$/.test(line)) {
          closeList();
          out.push('<blockquote>' + inline(line.replace(/^\s*>\s?/, '')) + '</blockquote>');
          continue;
        }

        // 列表
        const li = line.match(/^\s*([-*+]|\d+[.)])\s+(.*)$/);
        if (li) {
          if (!inList) {
            out.push('<ul>');
            inList = true;
          }
          out.push('<li>' + inline(li[2]) + '</li>');
          continue;
        }
        closeList();

        // 代码块
        if (/^\s*```/.test(line)) {
          const buf = [];
          i++;
          while (i < lines.length && !/^\s*```/.test(lines[i])) {
            buf.push(lines[i]);
            i++;
          }
          out.push('<pre><code>' + Text.escape(buf.join('\n')) + '</code></pre>');
          continue;
        }

        // 空行
        if (!line.trim()) {
          out.push('');
          continue;
        }

        // 普通段落（连续行合并）
        out.push('<p>' + inline(line) + '</p>');
      }
      closeList();
      closeTable();

      return out.join('\n');
    }
  };

  // ---- 油猴存储（含 localStorage 兜底，注入调试时也能用）----
  const Store = {
    PREFIX: 'apa_',
    available() {
      try {
        return typeof GM_setValue === 'function';
      } catch (error) {
        return false;
      }
    },
    get(key, fallback) {
      try {
        let v;
        if (Store.available()) {
          v = GM_getValue(Store.PREFIX + key);
        } else {
          v = localStorage.getItem(Store.PREFIX + key);
          if (v === null) {
            return fallback;
          }
        }
        if (v === undefined || v === null) {
          return fallback;
        }
        // 存的是 JSON 字符串，取回来要解回来。
        // 老版本存过真对象，这里也兼容（直接返回）。
        if (typeof v === 'string' && (v.charAt(0) === '[' || v.charAt(0) === '{')) {
          try {
            return JSON.parse(v);
          } catch (error) {
            return fallback;
          }
        }
        return v;
      } catch (error) {
        return fallback;
      }
    },
    set(key, value) {
      try {
        // 两条路径都存字符串（对象先 JSON 化）。
        // 原因：GM_setValue 存对象时，不同 Tampermonkey 版本/不同类型
        // （数组 vs 对象 vs 嵌套）序列化行为不一致，取回来时
        // Array.isArray 可能为 false，于是 Vault.day() 返回 []，
        // 表现就是「界面上有条目、汇总却说没有」。
        // 统一存 JSON 字符串就没有这个坑。
        const raw = (typeof value === 'object' && value !== null)
          ? JSON.stringify(value)
          : String(value);
        if (Store.available()) {
          GM_setValue(Store.PREFIX + key, raw);
        } else {
          localStorage.setItem(Store.PREFIX + key, raw);
        }
        return true;
      } catch (error) {
        Logger.warn('写入存储失败:', error);
        return false;
      }
    },
    del(key) {
      try {
        if (Store.available()) {
          GM_deleteValue(Store.PREFIX + key);
          return;
        }
        localStorage.removeItem(Store.PREFIX + key);
      } catch (error) {
        /* 忽略 */
      }
    }
  };

  // ==================================================================
  // 2.5 知识库层（Vault）
  // ------------------------------------------------------------------
  // 这是「知识生产线」的底座：把分析过的条目按天存起来，
  // 一条一仓（一天一个 key），避免单个 key 无限膨胀。
  //
  // 一个条目（entry）= 一次分析的产物：
  //   { id, day, kind, url, title, author, platform,
  //     snapshot: 入队那一刻抓下来的内容快照,
  //     analysis: 分析结果,
  //     status: 'queued' | 'running' | 'done' | 'failed',
  //     error, createdAt, finishedAt, images: [] }
  //
  // 为什么要快照：后台排队时页面早就滚走了，
  // 不当场存下内容，轮到它时上下文已经没了。
  // ==================================================================
  const Vault = {
    DAY_KEY: 'vault_day_',
    QUEUE_KEY: 'queue',
    MAX_DAYS: 60,

    /** 今天（本地时区）的日期键：2026-12-06 */
    todayKey() {
      const d = new Date();
      const p = n => String(n).padStart(2, '0');
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
    },

    /** 某天的条目数组 */
    day(day) {
      const raw = Store.get(Vault.DAY_KEY + (day || Vault.todayKey()), []);
      return Array.isArray(raw) ? raw : [];
    },

    /** 所有有内容的日期，新的在前 */
    days() {
      const out = [];
      for (let i = 0; i < Vault.MAX_DAYS; i++) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const p = n => String(n).padStart(2, '0');
        const key = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
        if (Vault.day(key).length) {
          out.push(key);
        }
      }
      return out;
    },

    /** 写入某个条目（按 id 合并） */
    /**
     * 写一条。
     *
     * 并发安全：写之前**重新读一次**，把这一瞬间别人加的条目也带上。
     * 否则用户一口气点四条时，四次写会互相覆盖 —— 库里最后只剩一条，
     * 其他的既不在队列里、也不在库里，等于凭空消失。
     */
    /**
     * 写操作的串行队列。
     *
     * 用户可能一口气点好几条，几个写操作几乎同时发生。
     * 「读-改-写」在并发下会互相覆盖（后写的把先写的抹掉）。
     * 把所有写排成一条链，一次只做一步，就没这个问题了。
     */
    _writeChain: Promise.resolve(),

    /** 把一个写操作排进队列 */
    _serial(fn) {
      const next = Vault._writeChain.then(fn, fn);
      Vault._writeChain = next.then(() => {}, () => {});
      return next;
    },

    put(entry) {
      // 整个「读-改-写」在队列里跑，别的写插不进来
      return Vault._serial(() => {
        const day = entry.day || Vault.todayKey();
        const list = Vault.day(day);
        const idx = list.findIndex(e => e.id === entry.id);
        if (idx === -1) {
          list.unshift(entry);
        } else {
          list[idx] = Object.assign({}, list[idx], entry);
        }
        Store.set(Vault.DAY_KEY + day, list);
        return entry;
      });
    },

    /** 按 id 找条目（跨天） */
    find(id) {
      const days = Vault.days();
      for (let i = 0; i < days.length; i++) {
        const hit = Vault.day(days[i]).find(e => e.id === id);
        if (hit) {
          return hit;
        }
      }
      return null;
    },

    /** 更新某个条目的字段 */
    /**
     * 更新某个条目的字段。
     *
     * 注意：队列里存的是**同一批条目的另一份拷贝**，
     * 只改库不改队列的话，nextQueued() 会一直返回同一条，
     * 变成「同一条被反复分析、后面的永远排不上」的死循环。
     * 所以这里两边一起改。
     */
    update(id, patch) {
      // 整个「读-改-写（库 + 队列）」在队列里跑
      return Vault._serial(() => {
        const hit = Vault.find(id);
        if (!hit) {
          return null;
        }
        const merged = Object.assign({}, hit, patch);
        const day = merged.day || Vault.todayKey();
        const list = Vault.day(day);
        const idx = list.findIndex(e => e.id === id);
        if (idx === -1) {
          list.unshift(merged);
        } else {
          list[idx] = Object.assign({}, list[idx], merged);
        }
        Store.set(Vault.DAY_KEY + day, list);
        // 同步队列里的那一份
        const q = Vault.queue();
        const qi = q.findIndex(e => e.id === id);
        if (qi !== -1) {
          q[qi] = Object.assign({}, q[qi], patch);
          Vault.setQueue(q);
        }
        return merged;
      });
    },

    /**
     * 标记一条为已读 / 未读。
     *
     * 「分析完」不等于「看过了」—— 后台跑完时人可能在刷别的。
     * 所以条目上单独记一个 read 标记，用户真的点开看过才置为已读。
     */
    setRead(id, read) {
      const hit = Vault.find(id);
      if (!hit) {
        return null;
      }
      return Vault.put(Object.assign({}, hit, {
        read: read !== false,
        readAt: read !== false ? Date.now() : 0
      }));
    },

    /** 某天的条目数 */
    countOf(day) {
      return Vault.day(day).length;
    },

    /** 总条目数 */
    totalCount() {
      return Vault.days().reduce((sum, d) => sum + Vault.day(d).length, 0);
    },

    /** 删除某天（或某条目） */
    remove(day, id) {
      if (id) {
        const list = Vault.day(day).filter(e => e.id !== id);
        Store.set(Vault.DAY_KEY + day, list);
        return list.length;
      }
      Store.del(Vault.DAY_KEY + day);
      return 0;
    },

    /**
     * 把内部状态摊到页面上一个隐藏节点里。
     * 油猴脚本跑在沙箱里，页面上的 JS 读不到它的变量 ——
     * 但 DOM 是共享的。这是唯一能从外部观察内部状态的办法。
     */
    debugDump(note) {
      try {
        const d = Vault.todayKey();
        const raw = Store.get(Vault.DAY_KEY + d, 'NOT_FOUND');
        const list = Vault.day(d);
        const q = Vault.queue();
        const payload = {
          note: note || '',
          today: d,
          days: Vault.days(),
          rawType: Array.isArray(raw) ? 'array[' + raw.length + ']' : typeof raw,
          dayCount: list.length,
          doneCount: list.filter(e => e.status === 'done').length,
          doneWithAnalysis: list.filter(e => e.status === 'done' && e.analysis).length,
          items: list.slice(0, 6).map(e => ({
            id: e.id, status: e.status, al: (e.analysis || '').length, day: e.day
          })),
          queue: q.map(e => ({ id: e.id, status: e.status, day: e.day, al: (e.analysis || '').length })),
          gm: Store.available()
        };
        let el = document.getElementById('apa-debug');
        if (!el) {
          el = DOM.create('div', { id: 'apa-debug' });
          el.style.display = 'none';
          DOM.mount(el);
        }
        el.textContent = JSON.stringify(payload);
      } catch (error) {
        let el = document.getElementById('apa-debug');
        if (!el) {
          el = DOM.create('div', { id: 'apa-debug' });
          el.style.display = 'none';
          DOM.mount(el);
        }
        el.textContent = JSON.stringify({ error: error.message });
      }
    },

    // ---- 队列 ----
    queue() {
      const raw = Store.get(Vault.QUEUE_KEY, []);
      return Array.isArray(raw) ? raw : [];
    },

    setQueue(list) {
      Store.set(Vault.QUEUE_KEY, list);
    },

    /**
     * 入队。
     *
     * 注意：这里必须**合并写**，不能直接「读出来 → push → 写回去」。
     * 因为用户可能一口气点好几条，几个提交几乎同时发生 ——
     * 那样它们会都读到同一份旧队列，后写的把先写的覆盖掉，
     * 结果只有一条进了队列（其余的在库里但永远排不上）。
     */
    enqueue(entry) {
      return Vault._serial(() => {
        const list = Vault.queue();
        if (!list.find(e => e.id === entry.id)) {
          list.push(entry);
        }
        Vault.setQueue(list);
        return entry;
      });
    },

    dequeue(id) {
      const list = Vault.queue().filter(e => e.id !== id);
      Vault.setQueue(list);
    },

    /** 队列里第一个待处理的 */
    nextQueued() {
      return Vault.queue().find(e => e.status === 'queued') || null;
    },

    queueStats() {
      const q = Vault.queue();
      return {
        total: q.length,
        queued: q.filter(e => e.status === 'queued').length,
        running: q.filter(e => e.status === 'running').length,
        failed: q.filter(e => e.status === 'failed').length
      };
    }
  };

  // ---- 设置 ----
  const Settings = {
    DEFAULTS: {
      gatewayBase: CONFIG.GATEWAY.base,
      gatewayKey: CONFIG.GATEWAY.key,
      model: CONFIG.GATEWAY.model,
      maxTokens: CONFIG.GATEWAY.maxTokens,
      reasoningEffort: CONFIG.GATEWAY.reasoningEffort,
      systemPrompt: CONFIG.PROMPT.system,
      userPrompt: CONFIG.PROMPT.user,
      maxComments: CONFIG.MAX_COMMENTS,
      autoScroll: CONFIG.AUTO_SCROLL_COMMENTS,
      notifyEnabled: true,
      rowTop: 0,
      activePreset: 'builtin-factcheck',
      concurrency: CONFIG.MAX_CONCURRENT
    },
    load() {
      const d = Settings.DEFAULTS;
      const s = {
        gatewayBase: Store.get('gatewayBase', d.gatewayBase),
        gatewayKey: Store.get('gatewayKey', d.gatewayKey),
        model: Store.get('model', d.model),
        maxTokens: Number(Store.get('maxTokens', d.maxTokens)) || d.maxTokens,
        reasoningEffort: Store.get('reasoningEffort', d.reasoningEffort),
        systemPrompt: Store.get('systemPrompt', d.systemPrompt),
        userPrompt: Store.get('userPrompt', d.userPrompt),
        maxComments: Store.get('maxComments', d.maxComments),
        autoScroll: Store.get('autoScroll', d.autoScroll),
        notifyEnabled: Store.get('notifyEnabled', d.notifyEnabled) !== false,
        rowTop: Number(Store.get('rowTop', d.rowTop)) || 0,
        activePreset: Store.get('activePreset', d.activePreset) || d.activePreset,
        concurrency: Number(Store.get('concurrency', d.concurrency)) || d.concurrency
      };
      return s;
    },
    save(patch) {
      Object.keys(patch || {}).forEach(k => Store.set(k, patch[k]));
    }
  };

  // ==================================================================
  // 2.5 提示词预设
  // ------------------------------------------------------------------
  // 「怎么让 AI 分析」这件事，用户要能自己掌控：
  //   - 改：编辑当前预设的系统提示词 / 用户提示词
  //   - 增：新建一份自己的（比如「只看数据不看政治」「专门盯数字」）
  //   - 切：一份份换着试，看哪种输出好用
  //
  // 一份预设 = 名称 + 系统提示词 + 用户提示词。
  // 当前生效的那份由 Settings.activePreset 记录。
  // ==================================================================
  const Presets = {
    KEY: 'presets',

    /** 内置预设：出厂就有的，不许删（可以改，改了会存进 overrides） */
    BUILTIN: [
      {
        id: 'builtin-factcheck',
        name: '默认 · 事实核查',
        desc: '四档判定 + 每行给具体核查动作',
        builtin: true
      }
    ],

    all() {
      const raw = Store.get(Presets.KEY, []);
      const list = Array.isArray(raw) ? raw : [];
      // 内置预设始终在最前面
      const builtins = Presets.BUILTIN.map(b => {
        const over = list.find(x => x.id === b.id);
        return over ? Object.assign({}, b, over, { builtin: true }) : b;
      });
      const custom = list.filter(x => !x.builtin);
      return builtins.concat(custom);
    },

    /**
     * 取一份预设的实际内容。
     *
     * 内置预设的文本**单独存一份**（存在预设数组里的 override），
     * 而不是读 settings —— 否则用户在内置预设上改了提示词、
     * 又切到别的预设再切回来，改动就丢了。
     */
    get(id) {
      const hit = Presets.all().find(p => p.id === id);
      if (!hit) {
        return null;
      }
      if (hit.builtin) {
        // 没单独存过 → 用出厂默认
        return {
          id: hit.id,
          name: hit.name,
          desc: hit.desc,
          builtin: true,
          system: hit.system !== undefined ? hit.system : Settings.DEFAULTS.systemPrompt,
          user: hit.user !== undefined ? hit.user : Settings.DEFAULTS.userPrompt
        };
      }
      return hit;
    },

    /** 当前生效的预设 */
    current() {
      const s = Settings.load();
      const id = s.activePreset || 'builtin-factcheck';
      return Presets.get(id) || Presets.get('builtin-factcheck');
    },

    /** 存一份（新建或更新） */
    save(preset) {
      const list = Store.get(Presets.KEY, []);
      const arr = Array.isArray(list) ? list : [];
      const now = Date.now();
      // 内置预设的 override 必须标上 builtin，否则会在列表里出现两份
      const isBuiltin = !!Presets.BUILTIN.find(b => b.id === preset.id);
      const i = arr.findIndex(x => x.id === preset.id);
      if (i === -1) {
        arr.push(Object.assign({ builtin: isBuiltin, createdAt: now }, preset, {
          builtin: isBuiltin, updatedAt: now
        }));
      } else {
        arr[i] = Object.assign({}, arr[i], preset, {
          builtin: isBuiltin, updatedAt: now
        });
      }
      Store.set(Presets.KEY, arr);
      return preset;
    },

    /** 删一份（内置的不给删） */
    remove(id) {
      const list = Store.get(Presets.KEY, []);
      const arr = (Array.isArray(list) ? list : []).filter(x => x.id !== id && !x.builtin);
      Store.set(Presets.KEY, arr);
      // 删掉的正好是当前用的 → 退回默认
      const s = Settings.load();
      if (s.activePreset === id) {
        Settings.save({ activePreset: 'builtin-factcheck' });
      }
    },

    /** 复制一份 */
    duplicate(id) {
      const src = Presets.get(id);
      if (!src) {
        return null;
      }
      return Presets.save({
        id: 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        name: src.name + ' 副本',
        desc: src.desc || '',
        system: src.system,
        user: src.user,
        builtin: false
      });
    },

    /** 切到某一份 —— 同时把它的文本同步进 Settings，PromptBuilder 照旧读 settings */
    activate(id) {
      const p = Presets.get(id);
      if (!p) {
        return null;
      }
      Settings.save({
        activePreset: p.id,
        systemPrompt: p.system,
        userPrompt: p.user
      });
      return p;
    }
  };


  // ==================================================================
  // 3. 抓取层
  // ==================================================================
  //
  // 统一输出形状：
  // {
  //   platform, url, account, browserState,
  //   post: { title, author, handle, text, createdAt, media: [], quote },
  //   comments: [{ author, text, likes, time, replies: [] }]
  // }
  //

  /** 通用 DOM 文本工具：从一个块里取「看起来像正文」的长文本 */
  function longestTextOf(scope, selector) {
    let best = '';
    const nodes = scope.querySelectorAll(selector);
    for (let i = 0; i < nodes.length; i++) {
      const t = DOM.text(nodes[i], { lines: true });
      if (t.length > best.length) {
        best = t;
      }
    }
    return best;
  }

  const XAdapter = {
    platform: 'x',

    /** 详情页的焦点帖 id */
    focalId() {
      const m = location.pathname.match(/\/status\/(\d+)/);
      return m ? m[1] : '';
    },

    /**
     * 当前登录账号。
     *
     * 新版 X 的坑：帖子作者的头像**不在 <article> 里**（作者块被拆到了
     * article 外的容器），所以「排除 article 内的头像」根本挡不住作者。
     * 真正的登录账号头像在顶栏那个 `aria-label="账号菜单"` 的按钮里。
     * 认法按可靠性排序：
     *   1. 账号菜单按钮（账号菜单 / Account menu）里的头像 alt
     *   2. 侧栏/导航里 alt 与 href 一致的头像
     *   3. 页面上第一个 alt="@handle" 的头像
     */
    currentAccount() {
      // 1. 账号菜单按钮
      const menus = document.querySelectorAll(
        'button[aria-label*="账号"], button[aria-label*="Account"], [slot="xds-menu-trigger"][aria-label*="账号"]'
      );
      for (let i = 0; i < menus.length; i++) {
        const img = menus[i].querySelector('img[alt^="@"]');
        if (img) {
          const alt = String(img.getAttribute('alt') || '').trim();
          if (alt) {
            return alt;
          }
        }
      }

      // 2. 侧栏/导航里的头像（alt 与 href 一致才算数）
      const avatars = document.querySelectorAll('img[alt^="@"]');
      const navHit = Array.prototype.find.call(avatars, img => {
        const alt = String(img.getAttribute('alt') || '').trim();
        const link = img.closest('a[href^="/"]');
        const href = link ? UrlUtil.handleFromHref(link.getAttribute('href')) : '';
        return href && alt.slice(1) === href && (img.closest('nav') || img.closest('[role="navigation"]'));
      });
      if (navHit) {
        return String(navHit.getAttribute('alt') || '').trim();
      }

      // 3. 页面上第一个带 @handle 的头像
      if (avatars.length) {
        const alt = String(avatars[0].getAttribute('alt') || '').trim();
        if (alt) {
          return alt;
        }
      }

      // 4. 账号切换按钮
      const btns = document.querySelectorAll('[data-testid="SideNav_AccountSwitcher_Button"]');
      for (let i = 0; i < btns.length; i++) {
        const m = String(btns[i].textContent || '').match(/@[A-Za-z0-9_]{1,20}/);
        if (m) {
          return m[0];
        }
      }
      return '未知（未识别登录账号）';
    },

    browserState() {
      const parts = [];
      parts.push('页面已登录（有账号头像）');
      const lang = document.documentElement.lang || 'zh';
      parts.push('界面语言 ' + lang);
      const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      parts.push(dark ? '深色模式' : '浅色模式');
      return parts.join('；');
    },

    /**
     * 页面上的所有 article（按文档顺序）。
     *
     * 去重是关键：详情页在 /photo/1 这类路径下会把同一份对话渲染两遍
     * （「对话视图」+「照片视图」），不去重会出现两条一模一样的主帖。
     * 做法：按 status id 去重，保留第一次出现的那个 DOM 节点。
     */
    articles() {
      const sel = CONFIG.SEL.x.article;
      const all = Array.from(document.querySelectorAll(sel))
        // 排除「文章长文」视图内部的 article（它不是一条帖子）
        .filter(a => !a.closest('[data-testid="twitterArticleReadView"]'))
        // 被引用的原帖装在 embedded-tweet-frame 里，它是要分析的素材，
        // 必须留下（早先这里把它排除了，导致引用帖整个丢失）。
        .filter(a => {
          const frame = a.closest('[data-slot="embedded-tweet-frame"]');
          if (!frame) {
            return true;
          }
          // frame 自己不算一条帖子，它里面的 article 才是
          return frame !== a && frame.contains(a);
        });
      const seen = new Set();
      const out = [];
      all.forEach(a => {
        const key = this.statusIdOf(a);
        if (key) {
          if (seen.has(key)) {
            return;
          }
          seen.add(key);
        }
        out.push(a);
      });
      return out;
    },

    /**
     * 这块 article 自己的 status id。
     *
     * 坑：X 把「被引用的原帖」渲染成父评论内部的独立 <article>，
     * 而外层 article 的 querySelectorAll 也会搜到里层的链接。
     * 所以必须排除「属于嵌套 article 的链接」，否则外层评论会拿到
     * 被引用帖的 id，去重时把被引用帖自己删掉（引用帖就丢了）。
     */
    statusIdOf(article) {
      const links = article.querySelectorAll(CONFIG.SEL.x.statusLink);
      for (let i = 0; i < links.length; i++) {
        // 只认自己这一层的链接
        if (links[i].closest(CONFIG.SEL.x.article) !== article) {
          continue;
        }
        const id = UrlUtil.statusId(links[i].getAttribute('href') || '');
        if (id) {
          return id;
        }
      }
      return '';
    },

    parseArticle(article) {
      const sel = CONFIG.SEL.x;
      // 正文：取最长的一块（X 的 div[dir=auto][lang] 里常混着作者名）
      let text = '';
      const textNodes = article.querySelectorAll(sel.text);
      for (let i = 0; i < textNodes.length; i++) {
        // 跳过嵌套 article（引用帖）里的正文 —— 那是另一条帖的内容，
        // 混进来会让这条评论的正文变成「评论 + 被引用的原帖」
        if (textNodes[i].closest(sel.article) !== article) {
          continue;
        }
        const t = DOM.text(textNodes[i], { lines: true, stripMore: true });
        if (t.length > text.length) {
          text = t;
        }
      }
      text = Text.clean(text);

      // 引用帖的正文没有 lang 属性（主帖与普通评论都有），
      // 所以取不到时再放宽一档：找 div[dir=auto] 里最长的那块，
      // 排除掉作者名、日期、互动数这些短块。
      if (!text) {
        const loose = article.querySelectorAll('div[dir="auto"]');
        let best = '';
        for (let i = 0; i < loose.length; i++) {
          if (loose[i].closest(sel.article) !== article) {
            continue;
          }
          const t = DOM.text(loose[i], { lines: true, stripMore: true });
          if (t.length > best.length && t.length > 12) {
            best = t;
          }
        }
        if (best) {
          text = Text.clean(best);
        }
      }

      // 作者
      // 注意：要排除嵌套 article（被引用帖）里的头像，否则会拿到引用帖作者的 handle
      const avatar = Array.prototype.find.call(
        article.querySelectorAll(sel.avatar),
        img => img.closest(sel.article) === article
      ) || article.querySelector(sel.avatar);
      const handle = avatar ? String(avatar.getAttribute('alt') || '').slice(1) : '';
      let name = '';
      if (handle) {
        const nameLink = Array.from(article.querySelectorAll('a[href="/' + handle + '"]'))
          .find(a => a.closest(sel.article) === article && a.querySelector('div[dir="auto"]'));
        if (nameLink) {
          name = String(nameLink.querySelector('div[dir="auto"]').textContent || '').trim();
        }
      }

      // 永久链接与 id
      // 注意 href 可能带后缀（/photo/1、/video/2、/analytics），
      // 所以只认「/status/数字」这一段存在，不要求结尾。
      // 同时排除属于嵌套 article 的链接（那是被引用帖的 permalink）。
      const links = Array.from(article.querySelectorAll(sel.statusLink));
      let permalink = '';
      let statusHref = '';
      for (let i = 0; i < links.length; i++) {
        if (links[i].closest(sel.article) !== article) {
          continue;
        }
        const href = links[i].getAttribute('href') || '';
        if (/\/status\/\d+/.test(href)) {
          statusHref = href;
          permalink = links[i].href.split('?')[0];
          break;
        }
      }
      const id = UrlUtil.statusId(statusHref);

      // 时间
      // 主帖的时间链接文字形如 "7:29 · 2026年11月20日"，回复是 "11月20日"。
      let createdAt = '';
      const timeEl = article.querySelector(sel.time);
      if (timeEl) {
        createdAt = timeEl.getAttribute('datetime') || '';
      }
      if (!createdAt) {
        for (let i = 0; i < links.length; i++) {
          // 排除属于嵌套 article 的链接（那是被引用帖的时间）
          if (links[i].closest(sel.article) !== article) {
            continue;
          }
          const href = links[i].getAttribute('href') || '';
          const label = String(links[i].textContent || '').trim();
          if (!/\/status\/\d+/.test(href) || !label || label.length > 24) {
            continue;
          }
          const ts = DateUtil.parseRel(label);
          if (ts) {
            createdAt = DateUtil.format(ts);
            break;
          }
        }
      }

      // 互动数：X 把四个指标塞在一个 role=group 的 aria-label 里，
      // 形如「7 回复、90 转帖、485 点赞、781 书签、40312 次观看」。
      // 拆成结构化数字，别把整串当"点赞数"用。
      const stats = this.parseStats(article);

      // 媒体
      // 分清三种图，别混：
      //   正文图   alt="图像"      —— 帖子本身配的图，要送给模型看
      //   卡片图   alt="卡片图像"  —— 链接卡的封面，跟着外链走
      //   头像     profile_images   —— 不要
      // 只要图还分不清，就退回「不是头像、不是卡片」的图。
      const media = [];
      const seen = new Set();
      Array.from(article.querySelectorAll('img[src*="pbs.twimg.com/media"]')).forEach(img => {
        const src = img.getAttribute('src') || '';
        if (!src || seen.has(src)) {
          return;
        }
        if (src.indexOf('profile_images') !== -1) {
          return;
        }
        const alt = String(img.getAttribute('alt') || '');
        if (alt.indexOf('卡片') !== -1) {
          return;
        }
        seen.add(src);
        media.push({
          type: 'photo',
          url: src,
          alt: alt && alt !== '图像' ? alt : '',
          w: img.naturalWidth || 0,
          h: img.naturalHeight || 0
        });
      });
      // 视频：拿封面图（模型能看静态帧），并记下有视频
      const video = article.querySelector('video');
      if (video) {
        const poster = video.getAttribute('poster') || '';
        media.push({ type: 'video', url: poster, poster: poster });
      }

      // 引用帖
      let quote = null;
      const embedded = article.querySelector('[data-slot="embedded-tweet-frame"]');
      if (embedded) {
        const qText = longestTextOf(embedded, sel.text);
        const qAvatar = embedded.querySelector(sel.avatar);
        quote = {
          author: qAvatar ? String(qAvatar.getAttribute('alt') || '') : '',
          text: Text.clean(qText)
        };
      }

      // 外部链接
      // 正文里的链接是 t.co 短链，但**显示文本就是真实域名**
      // （"arkm.com/explorer/addre…"），不用发网络请求就能知道它指向哪。
      const extLinks = [];
      const linkSeen = new Set();
      Array.from(article.querySelectorAll('a[href*="t.co/"], a[href^="http"]')).forEach(a => {
        if (a.closest(sel.article) !== article) {
          return;
        }
        const href = a.getAttribute('href') || '';
        if (!href || href.indexOf('x.com') !== -1 || href.indexOf('twitter.com') !== -1) {
          return;
        }
        // 同一个链接会出现多次：短链本体、展开的显示文本、
        // 「来自 xxx.com 的广告」—— 按去掉追踪参数后的 href 去重。
        const shown = String(a.textContent || '').trim();
        const bare = href.split('?')[0];
        if (linkSeen.has(bare)) {
          return;
        }
        linkSeen.add(bare);
        // 域名优先从显示文本取（X 会显示 "arkm.com/explorer/addre…"），
        // 取不到就从 href 取（显示文本可能是 "Watch the video now" 这种文案）。
        const domain = this.domainOf(shown) || this.domainOf(href);
        extLinks.push({
          url: href,
          // 显示文本通常被 X 截断成 "arkm.com/explorer/addre…"
          shown: shown,
          domain: domain,
          // 平台广告不是作者引用的内容，要分开标
          isAd: this.isAdLink(shown)
        });
      });

      // 链接卡：标题 + 描述 + 封面
      let card = null;
      const cardEl = article.querySelector('[data-testid="card.wrapper"], [data-slot="card"]');
      if (cardEl) {
        const cardImg = cardEl.querySelector('img');
        card = {
          title: String(cardEl.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200),
          image: cardImg ? (cardImg.getAttribute('src') || '') : ''
        };
      }

      return {
        id: id,
        url: permalink,
        author: name || handle,
        handle: handle,
        text: text,
        createdAt: createdAt,
        stats: stats,
        media: media,
        quote: quote,
        links: extLinks,
        card: card
      };
    },

    /**
     * 从链接的显示文本或 URL 里取域名。
     * X 把长链显示成 "arkm.com/explorer/addre…"（截断的），
     * 但开头就是域名 —— 不用发网络请求就知道它指向哪。
     */
    domainOf(text) {
      const s = String(text || '').trim();
      if (!s) {
        return '';
      }
      const m = s.match(/^(?:https?:\/\/)?([a-zA-Z0-9][a-zA-Z0-9.-]*\.[a-zA-Z]{2,})/);
      return m ? m[1].toLowerCase() : '';
    },

    /** 这条链接显示的文本是不是「广告」标记（不是正文引用） */
    isAdLink(text) {
      return /来自 .* 的广告|^广告$|promoted|sponsored/i.test(String(text || ''));
    },

    /**
     * 把「7 回复、90 转帖、485 点赞、781 书签、40312 次观看」拆成数字。
     * 「1.2万」这类缩写还原成整数，解析不出来就是 null（不猜）。
     */
    parseStats(article) {
      const group = article.querySelector(CONFIG.SEL.x.group);
      const label = group ? String(group.getAttribute('aria-label') || '') : '';
      const pick = re => {
        const m = label.match(re);
        return m ? Text.parseNum(m[1]) : null;
      };
      // 注意顺序与词形：「点赞」必须排在「赞」前面，
      // 否则 "485 点赞" 会先被 "赞" 抢走、留下前面的数字。
      const NUM = '([\\d.,]+\\s*[万千kKmM]?)';
      return {
        replies: pick(new RegExp(NUM + '\\s*(?:条|次|个)?\\s*(?:repl(?:y|ies)|回复)', 'i')),
        reposts: pick(new RegExp(NUM + '\\s*(?:条|次|个)?\\s*(?:repost|retweet|转发|转帖)', 'i')),
        likes: pick(new RegExp(NUM + '\\s*(?:条|次|个)?\\s*(?:like|点赞|喜欢|赞)', 'i')),
        bookmarks: pick(new RegExp(NUM + '\\s*(?:条|次|个)?\\s*(?:bookmark|书签)', 'i')),
        views: pick(new RegExp(NUM + '\\s*(?:条|次|个)?\\s*(?:view|查看|观看)', 'i')),
        raw: label
      };
    },

    /**
     * 建「可分析单元」索引。
     *
     * 每个单元 = 页面上的一条帖子或一条评论，带上：
     *   el        对应的 DOM 节点（点 ✦ 按钮时用它定位）
     *   data      解析出来的内容
     *   parentId  父单元 id（楼中楼回复的父评论；顶层评论的父是主帖）
     *   depth     层级（主帖 0，顶层评论 1，楼中楼 2…）
     *
     * 父子关系从 DOM 嵌套里读：X 的楼中楼回复是**嵌套在父评论 article 内部**的，
     * 所以 child.closest('article') 拿到的就是它的父评论。
     */
    buildUnits() {
      const focalId = this.focalId();
      const articles = this.articles();
      const units = [];
      const byEl = new Map();

      articles.forEach((el, index) => {
        const data = this.parseArticle(el);
        if (!data || !data.text) {
          return;
        }
        const unit = {
          el: el,
          index: index,
          data: data,
          id: data.id || ('idx-' + index),
          parentId: '',
          depth: 0
        };
        // 父子关系：DOM 里最近的祖先 article
        const parentEl = el.parentElement ? el.parentElement.closest('article') : null;
        unit.parentEl = parentEl || null;
        units.push(unit);
        byEl.set(el, unit);
      });

      // 第二遍：把 parentEl 换成 parentId，算出深度
      //
      // 重要：X 新版 DOM 里，**嵌套的 article 是「引用帖」，不是楼中楼回复**。
      // 实测：一条评论引用了另一条帖时，被引用的那条会以独立 <article>
      // 出现在父评论内部（article 内又嵌 article）。
      // 楼中楼回复在网页版默认不展开。
      // 所以嵌套关系要按「引用」处理，不能当成回复链。
      units.forEach(unit => {
        if (unit.parentEl && byEl.has(unit.parentEl)) {
          unit.parentId = byEl.get(unit.parentEl).id;
          unit.depth = byEl.get(unit.parentEl).depth + 1;
          unit.isQuote = true;
        }
      });

      // 主帖 = URL 里的那条；它没有父，是根
      let root = null;
      for (let i = 0; i < units.length; i++) {
        if (focalId && units[i].id === focalId) {
          root = units[i];
          break;
        }
      }
      if (!root && units.length) {
        root = units[0];
      }
      if (root) {
        root.isRoot = true;
        root.parentId = '';
        root.depth = 0;
      }
      units.forEach(u => {
        u.isRoot = u === root;
      });

      // 顶层评论的父 = 主帖（详情页里所有评论都在跟主帖对话）
      if (root) {
        units.forEach(u => {
          if (u !== root && u.depth === 0) {
            u.parentId = root.id;
            u.depth = 1;
          }
        });
      }

      // 被引用的帖不是独立评论：把它归到引用它的那条评论名下，
      // 在 prompt 里作为「引用的原帖」呈现，而不是当成另一条评论。
      const quotes = {};
      units.forEach(u => {
        if (u.isQuote) {
          const hostUnit = units.find(x => x.id === u.parentId);
          if (hostUnit) {
            if (!quotes[hostUnit.id]) {
              quotes[hostUnit.id] = [];
            }
            quotes[hostUnit.id].push({
              author: u.data.author || u.data.handle,
              handle: u.data.handle,
              text: u.data.text,
              url: u.data.url,
              createdAt: u.data.createdAt
            });
            u.isQuoted = true;
          }
        }
      });

      return { units: units, byEl: byEl, root: root, quotes: quotes };
    },

    /** 按 DOM 节点找单元（点 ✦ 按钮时用） */
    unitOf(el) {
      const cache = this._units;
      if (!cache) {
        return null;
      }
      if (cache.byEl.has(el)) {
        return cache.byEl.get(el);
      }
      // 按钮可能挂在单元内部的某个子节点上，向上找最近的 article
      const article = el && el.closest ? el.closest(CONFIG.SEL.x.article) : null;
      return article && cache.byEl.has(article) ? cache.byEl.get(article) : null;
    },

    /** 刷新单元索引（X 会重渲染） */
    refreshUnits() {
      this._units = this.buildUnits();
      return this._units;
    },

    /**
     * 解析当前页面。
     * focusEl 给定时（用户点了某条评论的 ✦），以那条为焦点，
     * 并把它的父帖、兄弟评论一起带上 —— 这是评论区分析的关键：
     * 单看一句「我上次也这么干过，结果爆仓了」毫无意义，
     * 必须知道它在回哪条帖子、在跟谁讨论。
     */
    parse(focusEl) {
      const cache = this.refreshUnits();
      const units = cache.units;
      const root = cache.root;

      if (!units.length) {
        return {
          post: { id: '', url: location.href, author: '', handle: '', text: '', createdAt: '', stats: null, media: [], quote: null },
          comments: [],
          focus: null,
          context: null
        };
      }

      const toComment = u => ({
        id: u.id,
        author: u.data.author || u.data.handle,
        handle: u.data.handle,
        text: u.data.text,
        likes: u.data.stats && u.data.stats.likes != null ? String(u.data.stats.likes) : '',
        time: u.data.createdAt,
        url: u.data.url,
        depth: u.depth,
        replies: []
      });

      // 焦点单元
      let focus = null;
      if (focusEl) {
        focus = this.unitOf(focusEl);
      }
      if (!focus) {
        focus = root;
      }

      // 焦点所在的对话链：从根一路到焦点的父链
      const chain = [];
      let cursor = focus;
      const guard = new Set();
      while (cursor && !guard.has(cursor.id)) {
        guard.add(cursor.id);
        chain.unshift(cursor);
        cursor = cursor.parentId
          ? units.find(u => u.id === cursor.parentId)
          : null;
      }

      // 主帖（根）
      const post = root ? root.data : { id: '', url: location.href, author: '', handle: '', text: '', createdAt: '', stats: null, media: [], quote: null };

      // 全部评论：排除主帖，也排除「被引用的原帖」
      // （引用帖不是评论，它挂在引用它的那条评论名下）
      const comments = units
        .filter(u => u !== root && !u.isQuoted)
        .map(toComment);

      // 页面类型决定这些「非主帖」到底是什么：
      //   详情页  —— 它们是评论区的回复
      //   时间线  —— 它们是时间线上别的帖子，跟主帖没有对话关系
      // 分清了，提示词才不会让模型把时间线上的帖子当成评论来分析。
      const isConversation = /\/status\/\d+/.test(location.pathname);

      // 焦点上下文
      let context = null;
      if (focus) {
        // 父链（不含焦点自己）
        const ancestors = chain.slice(0, chain.length - 1);
        // 同层兄弟：父节点的所有直接子节点（同样排除引用帖）
        const parentUnit = focus.parentId ? units.find(u => u.id === focus.parentId) : null;
        const siblings = parentUnit
          ? units.filter(u => u.parentId === parentUnit.id && u.id !== focus.id && !u.isQuoted).map(toComment)
          : [];
        // 焦点下面挂着的引用帖
        const focusQuotes = cache.quotes && cache.quotes[focus.id] ? cache.quotes[focus.id] : [];

        context = {
          focus: toComment(focus),
          // 祖先链：焦点上面每一层的帖子（从主帖到直接父评论）
          ancestors: ancestors.map(u => ({
            id: u.id,
            author: u.data.author || u.data.handle,
            handle: u.data.handle,
            text: u.data.text,
            time: u.data.createdAt,
            url: u.data.url,
            depth: u.depth,
            isRoot: u === root,
            quotes: cache.quotes && cache.quotes[u.id] ? cache.quotes[u.id] : []
          })),
          siblings: siblings,
          quotes: focusQuotes,
          // 该条评论下面有多少条回复（网页版默认不展开，只能给计数）
          replyCount: focus.data.stats && focus.data.stats.replies != null ? focus.data.stats.replies : null,
          parentIsRoot: !parentUnit || parentUnit === root,
          // 时间线上这些帖子彼此独立，没有对话关系
          siblingsAreReplies: isConversation
        };
      }

      return {
        post: post,
        comments: comments,
        focus: focus ? toComment(focus) : null,
        context: context,
        // 页面形态：对话页（详情）还是时间线（首页）
        isConversation: isConversation
      };
    }
  };

  const XhsAdapter = {
    platform: 'xiaohongshu',

    /**
     * 当前登录账号。
     *
     * 小红书网页版的限制：侧栏只渲染一个"我"字（见 side-bar 的 avatar），
     * 没有把昵称渲染成可读文本 —— 所以昵称在纯 DOM 里取不到。
     * 认法：
     *   1. 侧栏出现"我"或头像 → 已登录，但昵称不可读
     *   2. 页面出现"登录"按钮 → 未登录
     * 不编造昵称。
     */
    currentAccount() {
      const side = document.querySelector('.side-bar, .sidebar');
      if (side) {
        const t = String(side.textContent || '').replace(/\s+/g, ' ').trim();
        // 侧栏里除导航文案外还有"我"字，代表自己的账号入口
        if (/我/.test(t)) {
          return '已登录（小红书网页版不暴露昵称，仅显示「我」）';
        }
      }
      const loginBtn = document.querySelector('.login-btn, .side-bar .login');
      if (loginBtn) {
        return '未登录';
      }
      return '未知（未识别登录状态）';
    },

    browserState() {
      const parts = [];
      const loginBtn = document.querySelector('.login-btn, .side-bar .login');
      parts.push(loginBtn ? '未登录' : '已登录（有账号信息）');
      parts.push('小红书网页版');
      return parts.join('；');
    },

    /**
     * 从某个容器里取一个纯数字计数。
     * 小红书的结构：<div class="like-wrapper"><span class="count">93</span></div>
     * 取不到数字就返回 null（不猜、不填 0）。
     *
     * 关键：笔记头部与每条评论里都有 like-wrapper，
     * 必须排除评论区（.comment-item / .comments-container）里的那些，
     * 否则拿到的是第一条评论的点赞数。
     */
    pickCount(scope, selector) {
      if (!scope || !scope.querySelectorAll) {
        return null;
      }
      const nodes = Array.from(scope.querySelectorAll(selector));
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        if (el.closest('.comment-item, .comments-container, .comment-inner-container, .parent-comment')) {
          continue;
        }
        const raw = String(el.textContent || '').trim();
        if (raw && /[\d]/.test(raw)) {
          return raw;
        }
      }
      return null;
    },

    /**
     * 供 Marks 自愈循环使用：列出页面上可分析的单元。
     *
     * 小红书有两种页面：
     *   - 详情页（#/explore/xxx）：主帖 + 评论区
     *   - 发现页（#/explore）：一屏笔记卡片，用户刷的就是这个
     * 两种都要能点开分析，否则「刷首页 → 分析」这个主场景就没了。
     */
    refreshUnits() {
      const units = [];
      const sel = CONFIG.SEL.xhs;

      // ---- 详情页：主帖 + 评论 ----
      const container = document.querySelector(sel.container);
      if (container) {
        const rootEl = container;
        const data = XhsAdapter.parse();
        const root = {
          el: rootEl,
          data: data.post,
          id: 'xhs-root',
          parentId: '',
          depth: 0,
          isQuote: false,
          isQuoted: false
        };
        units.push(root);
        data.comments.forEach((c, i) => {
          const el = c.el;
          if (!el) {
            return;
          }
          units.push({
            el: el,
            data: c,
            id: c.id || ('xhs-c' + i),
            parentId: 'xhs-root',
            depth: 1,
            isQuote: false,
            isQuoted: false
          });
        });
        return { units: units, root: root };
      }

      // ---- 发现页：笔记卡片 ----
      const cards = document.querySelectorAll(CONFIG.SEL.xhs.card);
      cards.forEach((card, i) => {
        const link = card.querySelector('a[href*="/explore/"]');
        const titleEl = card.querySelector(CONFIG.SEL.xhs.cardTitle);
        const authorEl = card.querySelector(CONFIG.SEL.xhs.cardAuthor);
        const cover = card.querySelector(CONFIG.SEL.xhs.cardCover);
        units.push({
          el: card,
          data: {
            id: 'xhs-card-' + i,
            url: link ? link.getAttribute('href') : '',
            title: titleEl ? String(titleEl.textContent || '').trim() : '',
            author: authorEl ? String(authorEl.textContent || '').trim() : '',
            handle: authorEl ? String(authorEl.textContent || '').trim() : '',
            text: titleEl ? String(titleEl.textContent || '').trim() : '',
            media: cover && cover.src ? [{ url: cover.src, type: 'image' }] : [],
            stats: {},
            isCard: true
          },
          id: 'xhs-card-' + i,
          parentId: '',
          depth: 0,
          isQuote: false,
          isQuoted: false
        });
      });
      return { units: units, root: units[0] || null };
    },

    /**
     * 解析当前页面。
     *
     * focusEl：用户点了哪个单元的 ✦ 按钮（评论节点或卡片节点）。
     * 发现页（无 #noteContainer）时，把焦点卡片当"帖子"来解析。
     */
    parse(focusEl) {
      const sel = CONFIG.SEL.xhs;
      const container = document.querySelector(sel.container);
      if (!container) {
        // ---- 发现页：焦点卡片 ----
        const card = focusEl && focusEl.closest ? (focusEl.closest(sel.card) || focusEl) : null;
        if (!card || !card.querySelector) {
          return { post: null, comments: [], focus: null, context: null, isConversation: false };
        }
        const link = card.querySelector('a[href*="/explore/"]');
        const titleEl = card.querySelector(sel.cardTitle);
        const authorEl = card.querySelector(sel.cardAuthor);
        const cover = card.querySelector(sel.cardCover);
        const href = link ? link.getAttribute('href') : '';
        const abs = href ? (href.startsWith('http') ? href : location.origin + href) : location.href;
        const title = titleEl ? String(titleEl.textContent || '').trim() : '';
        const author = authorEl ? String(authorEl.textContent || '').trim() : '';
        return {
          post: {
            id: (abs.match(/\/explore\/([0-9a-zA-Z]+)/) || [])[1] || '',
            url: abs,
            author: author,
            handle: '',
            title: title,
            text: title,
            media: cover && cover.src ? [{ url: cover.src, type: 'image' }] : [],
            stats: {},
            isCard: true
          },
          comments: [],
          focus: {
            id: 'xhs-card',
            author: author,
            text: title,
            isRoot: true,
            isCard: true
          },
          context: {
            focus: null,
            ancestors: [],
            siblings: [],
            quotes: [],
            replyCount: 0,
            parentIsRoot: true,
            siblingsAreReplies: false
          },
          isConversation: false
        };
      }

      const titleEl = container.querySelector(sel.title);
      const descEl = container.querySelector(sel.desc);
      const title = titleEl ? String(titleEl.textContent || '').trim() : '';
      const desc = descEl ? DOM.text(descEl, { lines: true }) : '';

      const authorEl = container.querySelector(sel.authorName);
      const author = authorEl ? String(authorEl.textContent || '').trim() : '';

      // 互动条：点赞 / 收藏 / 评论数分别取，别把整个 engage-bar 的文字
      // （含输入框的「说点什么...」）当成互动数据。
      const stats = {
        likes: this.pickCount(container, '.like-wrapper .count, .like-wrapper'),
        collects: this.pickCount(container, '.collect-wrapper .count, .collect-wrapper'),
        comments: this.pickCount(container, '.chat-wrapper .count, .chat-wrapper'),
        raw: ''
      };
      if (stats.likes == null && stats.collects == null && stats.comments == null) {
        // 结构变了才退回整段文字
        const engage = container.querySelector(sel.engage);
        stats.raw = engage ? String(engage.textContent || '').replace(/\s+/g, ' ').trim() : '';
      }

      // 标签
      const tags = Array.from(container.querySelectorAll('a.tag, .tag, [class*="tag"]'))
        .map(n => String(n.textContent || '').trim())
        .filter(t => t && t.length < 30)
        .slice(0, 10);

      // 媒体
      const media = [];
      const seen = new Set();
      Array.from(container.querySelectorAll('img')).forEach(img => {
        const src = img.getAttribute('src') || '';
        if (src && src.indexOf('http') === 0 && src.indexOf('avatar') === -1 && !seen.has(src)) {
          seen.add(src);
          media.push({ type: 'photo', url: src });
        }
      });
      if (container.querySelector('video')) {
        media.push({ type: 'video' });
      }

      // 评论
      const comments = [];
      const commentNodes = document.querySelectorAll(sel.comment);
      for (let i = 0; i < commentNodes.length; i++) {
        const c = commentNodes[i];
        const nameEl = c.querySelector(sel.commentName);
        const contentEl = c.querySelector(sel.commentContent);
        const likeEl = c.querySelector(sel.commentLike);
        const timeEl = c.querySelector(sel.time);
        const text = contentEl ? DOM.text(contentEl, { lines: true }) : '';
        if (!text) {
          continue;
        }
        const replies = [];
        const replyNodes = c.querySelectorAll(sel.commentReply);
        for (let j = 0; j < replyNodes.length; j++) {
          const rt = DOM.text(replyNodes[j], { lines: true });
          if (rt) {
            replies.push({ author: '', text: rt });
          }
        }
        comments.push({
          id: 'xhs-c' + (c.getAttribute('id') || (c.dataset && c.dataset.id) || (c.dataset && c.dataset.commentId) || String(comments.length)),
          el: c,
          author: nameEl ? String(nameEl.textContent || '').trim() : '',
          text: text,
          likes: likeEl ? String(likeEl.textContent || '').trim() : '',
          time: timeEl ? String(timeEl.textContent || '').trim() : '',
          replies: replies
        });
      }

      // ---- 正文里的外链（需要单独分析引用了什么） ----
      const extLinks = [];
      if (container) {
        const anchors = container.querySelectorAll('a[href^="http"]');
        for (let i = 0; i < anchors.length; i++) {
          const a = anchors[i];
          const href = a.getAttribute('href') || '';
          if (!href || href.indexOf('xiaohongshu.com') !== -1) {
            continue;
          }
          let domain = '';
          try {
            domain = new URL(href).hostname;
          } catch (e) {
            domain = href.split('/')[2] || '';
          }
          extLinks.push({
            url: href,
            text: String(a.textContent || '').trim(),
            domain: domain,
            isAd: false
          });
        }
      }

      // ---- 焦点：用户点了哪条评论的 ✦ ----
      let focus = null;
      let context = null;
      if (focusEl) {
        const target = focusEl.closest ? (focusEl.closest(sel.comment) || focusEl) : focusEl;
        const hit = comments.find(c => c.el === target);
        if (hit) {
          focus = {
            id: hit.id,
            author: hit.author,
            text: hit.text,
            likes: hit.likes,
            time: hit.time,
            isRoot: false,
            isComment: true
          };
          context = {
            focus: focus,
            ancestors: [{
              id: 'xhs-root',
              author: author,
              text: desc || title,
              isRoot: true,
              title: title
            }],
            siblings: comments.filter(c => c.id !== hit.id).map(c => ({
              id: c.id, author: c.author, text: c.text, likes: c.likes, time: c.time
            })),
            quotes: [],
            replyCount: comments.length,
            parentIsRoot: true,
            siblingsAreReplies: true
          };
        }
      }

      return {
        post: {
          id: (location.pathname.match(/\/(explore|discovery\/item)\/([0-9a-zA-Z]+)/) || [])[2] || '',
          url: location.href,
          author: author,
          handle: '',
          title: title,
          text: desc,
          createdAt: '',
          stats: stats,
          tags: tags,
          media: media,
          quote: null,
          links: extLinks,
          card: null
        },
        comments: comments,
        focus: focus,
        context: context,
        isConversation: true
      };
    }
  };

  const GenericAdapter = {
    platform: '通用网页',

    currentAccount() {
      return '未识别（通用网页）';
    },

    browserState() {
      return '通用网页：' + location.hostname;
    },

    parse() {
      const sel = CONFIG.SEL.generic;
      const articles = Array.from(document.querySelectorAll(sel.article));
      let post = null;
      const comments = [];
      if (articles.length) {
        const main = articles[0];
        post = {
          id: '',
          url: location.href,
          author: '',
          handle: '',
          title: (document.title || '').trim(),
          text: longestTextOf(main, sel.text),
          createdAt: '',
          stats: '',
          media: [],
          quote: null
        };
        articles.slice(1).forEach(a => {
          const t = longestTextOf(a, sel.text);
          if (t) {
            comments.push({ author: '', text: t, likes: '', time: '', replies: [] });
          }
        });
      } else {
        post = {
          id: '',
          url: location.href,
          author: '',
          handle: '',
          title: (document.title || '').trim(),
          text: DOM.text(document.body, { lines: true, drop: 'script,style,nav,aside,header,footer,button' }),
          createdAt: '',
          stats: '',
          media: [],
          quote: null
        };
      }
      const commentNodes = document.querySelectorAll(sel.comment);
      for (let i = 0; i < commentNodes.length; i++) {
        const t = DOM.text(commentNodes[i], { lines: true });
        if (t && t.length > 4) {
          comments.push({ author: '', text: t, likes: '', time: '', replies: [] });
        }
      }
      return { post: post, comments: comments, focus: null, context: null };
    }
  };

  const Adapter = {
    get() {
      // 测试钩子：验收测试页用它把真实抓取结果注入进来，
      // 这样不用在真站点上跑就能验完整链路。
      if (typeof window !== 'undefined' && window.__APA_FAKE_ADAPTER) {
        return window.__APA_FAKE_ADAPTER;
      }
      if (PLATFORM === 'x') {
        return XAdapter;
      }
      if (PLATFORM === 'xhs') {
        return XhsAdapter;
      }
      return GenericAdapter;
    }
  };

  /** 抓取当前页面的帖子与评论 */
  const Capture = {
    /**
     * 抓取的互斥锁。
     *
     * 下滚加载评论是**全局副作用** —— 一次只能有一个在滚，
     * 否则两个抓取互相把页面滚回顶部，抓到的都是错的。
     * 所以：并发提交没问题，但**抓取阶段排队**。
     */
    _lock: null,

    /** 拿锁（等前面那个抓完） */
    async lock() {
      const prev = Capture._lock;
      let release;
      Capture._lock = new Promise(r => { release = r; });
      if (prev) {
        await prev;
      }
      return () => release();
    },

    /** 下滚加载更多评论（小红书评论区是懒加载的） */
    /**
     * 下滚加载更多评论。
     *
     * 小红书：评论区在整页里懒加载，只能滚页面。
     * X：评论区是**独立的滚动容器**，而且详情页下面的推荐流会无限加载 ——
     *   滚整页会把推荐流也拉出来（按钮数量暴涨、还抓错东西）。
     *   所以 X 要滚评论区那个容器，不是页面。
     */
    async scrollForComments(rounds) {
      const times = Number(rounds) || 0;
      if (times <= 0) {
        return;
      }
      const y0 = window.scrollY;

      // X：找评论区自己的滚动容器
      let scroller = null;
      if (PLATFORM === 'x') {
        const cands = [
          'div[aria-label*="Post timeline"]',
          '[data-testid="conversationView"] div[style*="overflow"]',
          'article ~ div [style*="overflow-y"]'
        ];
        for (const sel of cands) {
          const el = document.querySelector(sel);
          if (el && el.scrollHeight > el.clientHeight + 40) {
            scroller = el;
            break;
          }
        }
      }

      if (scroller) {
        // 滚容器：不影响页面，也不会触发推荐流加载
        const step = Math.max(400, Math.floor(scroller.clientHeight * 0.9));
        for (let i = 0; i < times; i++) {
          scroller.scrollTop += step;
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
        scroller.scrollTop = 0;
      } else {
        // 滚页面（小红书 / 找不到容器时）
        for (let i = 0; i < times; i++) {
          window.scrollBy(0, Math.max(600, Math.floor(window.innerHeight * 0.9)));
          await new Promise(resolve => setTimeout(resolve, 1200));
        }
        window.scrollTo(0, y0);
      }
      await new Promise(resolve => setTimeout(resolve, 400));
    },

    /**
     * 抓取当前页面。
     * focusEl：用户点了哪条帖子/评论的 ✦ 按钮（DOM 节点）。
     *           给了就以它为焦点，并把父帖与同层讨论一起带上。
     */
    async run(focusEl, unitId) {
      const adapter = Adapter.get();
      const settings = Settings.load();
      // 只有「要下滚」时才需要互斥 —— 下滚是全局副作用，
      // 两个同时滚会互相把页面滚回去，抓到错的东西。
      // X 的评论是渲染好的（一次就给全），不滚，所以不加锁、真正并发。
      const needScroll = !!settings.autoScroll && PLATFORM === 'xhs';
      const release = needScroll ? await Capture.lock() : null;
      try {
        if (needScroll) {
          await this.scrollForComments(settings.autoScroll);
        }
        const parsed = adapter.parse(focusEl);
        const comments = (parsed.comments || []).slice(0, settings.maxComments);
        // 焦点单元的稳定标识。
        // 优先用调用方直接给的 unitId —— 从 DOM 反查不可靠：
        // unit.el 是文章本身，按钮是它的**子节点**，
        // closest('.apa-mark') 往上找是找不到的。
        let uid = unitId || '';
        if (!uid && focusEl) {
          const btn = focusEl.closest ? focusEl.closest('.' + Marks.MARK_CLASS) : null;
          if (btn) {
            uid = btn.getAttribute('data-apa-for') || '';
          }
        }
        if (!uid) {
          // 没点具体某条 → 用主帖的标识
          const rootBtn = document.querySelector('.' + Marks.MARK_CLASS + '[data-apa-for]');
          if (rootBtn) {
            uid = rootBtn.getAttribute('data-apa-for') || '';
          }
        }
        return {
          platform: adapter.platform,
          url: location.href,
          account: adapter.currentAccount(),
          browserState: adapter.browserState(),
          unitId: uid,
          post: parsed.post,
          comments: comments,
          focus: parsed.focus || null,
          context: parsed.context || null,
          // 详情页=对话页（有评论区上下文）；发现页卡片=不是
          isConversation: parsed.isConversation !== false
        };
      } finally {
        if (release) {
          release();
        }
      }
    }
  };

  // ==================================================================
  // 3.5 图片层：把帖子配的图真正取回来，交给模型看
  // ------------------------------------------------------------------
  // 帖子里的图常常就是全部信息量所在（一张指标截图、一张公告截图）。
  // 只把「这里有一张图」写在文字里等于没给。
  //
  // 做法：把图抓成 data: URL，放进 OpenAI 格式的 image_url 块。
  // 抓图走 GM_xmlhttpRequest（油猴里不受混合内容与跨域限制），
  // 拿不到就退回页面自己的 fetch。
  // ==================================================================
  const Images = {
    /** 把一张图变成 {dataUrl, mime}；失败返回 null */
    fetchOne(url) {
      return new Promise(resolve => {
        let finished = false;
        const done = result => {
          if (finished) {
            return;
          }
          finished = true;
          resolve(result);
        };
        // 兜底超时：GM 与 fetch 都不一定可靠地回调，
        // 没有它，一张取不到图就能把整个分析拖死。
        const guard = setTimeout(() => done(null), CONFIG.IMAGE_FETCH_TIMEOUT + 3000);
        const handle = (blob, mime) => {
          clearTimeout(guard);
          if (!blob || !blob.type || blob.type.indexOf('image') !== 0) {
            done(null);
            return;
          }
          if (blob.size > CONFIG.MAX_IMAGE_BYTES) {
            done(null);
            return;
          }
          const reader = new FileReader();
          reader.onload = () => done({ dataUrl: String(reader.result || ''), mime: blob.type, size: blob.size });
          reader.onerror = () => done(null);
          reader.readAsDataURL(blob);
        };

        if (typeof GM_xmlhttpRequest === 'function') {
          GM_xmlhttpRequest({
            method: 'GET',
            url: url,
            responseType: 'blob',
            timeout: CONFIG.IMAGE_FETCH_TIMEOUT,
            onload(res) {
              if (res.status < 200 || res.status >= 300) {
                clearTimeout(guard);
                done(null);
                return;
              }
              handle(res.response, res.responseHeaders ? guessMime(res.responseHeaders) : 'image/jpeg');
            },
            onerror() {
              clearTimeout(guard);
              done(null);
            },
            ontimeout() {
              clearTimeout(guard);
              done(null);
            }
          });
          return;
        }

        // fetch 分支必须自带超时：图片服务器不响应时，
        // fetch 会一直挂着，整个分析就卡在那儿不动了。
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            clearTimeout(guard);
            done(null);
          }
        }, CONFIG.IMAGE_FETCH_TIMEOUT);

        fetch(url, { credentials: 'omit' })
          .then(res => {
            if (!res.ok) {
              if (!settled) {
                settled = true;
                clearTimeout(timer);
                done(null);
              }
              return null;
            }
            return res.blob();
          })
          .then(blob => {
            if (settled) {
              return;
            }
            settled = true;
            clearTimeout(timer);
            handle(blob, blob ? blob.type : '');
          })
          .catch(() => {
            if (settled) {
              return;
            }
            settled = true;
            clearTimeout(timer);
            clearTimeout(guard);
            done(null);
          });
      });
    },

    /**
     * 抓一组图。
     * 返回 [{dataUrl, mime, alt, w, h, url}]，失败的那张直接略过。
     */
    async fetchAll(media) {
      if (!CONFIG.ANALYZE_IMAGES || !media || !media.length) {
        return [];
      }
      const photos = media.filter(m => m.type === 'photo' && m.url).slice(0, CONFIG.MAX_IMAGES);
      const out = [];
      for (let i = 0; i < photos.length; i++) {
        const m = photos[i];
        const got = await Images.fetchOne(m.url);
        if (got && got.dataUrl) {
          out.push({
            dataUrl: got.dataUrl,
            mime: got.mime,
            alt: m.alt || '',
            w: m.w || 0,
            h: m.h || 0,
            url: m.url
          });
        }
      }
      return out;
    }
  };

  /** 从响应头里猜 MIME */
  function guessMime(headers) {
    const s = String(headers || '').toLowerCase();
    const m = s.match(/content-type:\s*([^;\r\n]+)/);
    return m ? m[1].trim() : 'image/jpeg';
  }

  /**
   * 帖子分析状态。
   *
   * 为什么要单独一张表：
   *   - 知识库里的条目 id 是时间戳，跟帖子本身对不上；
   *   - 刷新页面后要还能记得「这条我分析过了」；
   *   - 按钮的图标要能一眼反映状态（未分析/排队中/分析中/已分析/失败）。
   *
   * 键用帖子的稳定标识（X 是 status id，小红书是笔记 id），
   * 值记状态 + 分析结果所在的条目 id。
   */
  const Status = {
    KEY: 'status_map',

    all() {
      const raw = Store.get(Status.KEY, {});
      return (raw && typeof raw === 'object') ? raw : {};
    },

    get(unitId) {
      if (!unitId) {
        return null;
      }
      const hit = Status.all()[unitId];
      return hit ? hit : null;
    },

    /**
     * 设状态。done 时把 entryId 记上，点了能跳回知识库。
     *
     * 并发安全：几个分析同时完成时，读-改-写会互相覆盖
     * （后写的把先写的状态抹掉，那条帖子的图标就永远停在旧状态）。
     */
    set(unitId, state, entryId) {
      if (!unitId) {
        return null;
      }
      return Vault._serial(() => {
        const map = Status.all();
        map[unitId] = {
          state: state,
          entryId: entryId || (map[unitId] && map[unitId].entryId) || '',
          at: Date.now()
        };
        Store.set(Status.KEY, map);
        return map[unitId];
      });
    },

    clear(unitId) {
      const map = Status.all();
      delete map[unitId];
      Store.set(Status.KEY, map);
    },

    /** 某个状态吗 */
    is(unitId, state) {
      const hit = Status.get(unitId);
      return !!hit && hit.state === state;
    }
  };

  // ==================================================================
  // 3.6 后台队列执行器
  // ------------------------------------------------------------------
  // 「点一下就分析、然后接着逛」这件事的技术实现：
  //
  // 注意：**「后台」是实现细节，不是用户概念。**
  // 用户界面里不出现「丢进后台」这类词；用户只想知道"我点了，它在分析"。
  //
  //   1. 入队时立刻抓快照（页面马上就没了，必须先存下来）
  //   2. 队列串行执行（一次一个），不跟用户当前操作抢资源
  //   3. 每完成一条就落库 + 发一条安静的通知
  //   4. 失败只标记，不阻塞后面的
  //
  // 关键约束：**绝不能因为排队而影响用户正在做的事**。
  // 所以：不弹模态框、不抢焦点、不改当前页面。
  // ==================================================================
  const Worker = {
    /** 正在跑的任务：entryId → {startedAt} */
    active: {},
    lastError: '',
    notify: null,   // UI 注入的通知回调

    /**
     * 实时输出的订阅者。
     *
     * 后台分析不是「跑完才给结果」，而是**边跑边广播**：
     * 谁在看这条分析（面板打开了、用户点了那个 ⟳），
     * 就实时收到思考链和正文增量，直接渲染出来。
     */
    listeners: {},

    /** 订阅某条分析的实时输出，返回取消订阅的函数 */
    listen(entryId, fn) {
      if (!entryId) {
        return () => {};
      }
      if (!Worker.listeners[entryId]) {
        Worker.listeners[entryId] = [];
      }
      Worker.listeners[entryId].push(fn);
      return () => {
        const list = Worker.listeners[entryId] || [];
        const i = list.indexOf(fn);
        if (i !== -1) {
          list.splice(i, 1);
        }
      };
    },

    /** 广播增量 */
    broadcast(entryId, type, payload) {
      const list = Worker.listeners[entryId] || [];
      list.slice().forEach(fn => {
        try {
          fn(type, payload);
        } catch (error) {
          /* 忽略单个订阅者的错误 */
        }
      });
    },

    /** 入队：抓快照 → 存库 → 排队 */
    async submit(data, options) {
      const opts = options || {};
      const id = 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      const day = Vault.todayKey();

      // 快照：把内容原样存下来。图片不存二进制，只存 URL（存二进制会把
      // 存储撑爆；真正分析时再按需取那一张）。
      const snapshot = {
        platform: data.platform,
        url: data.url,
        account: data.account,
        browserState: data.browserState,
        // 帖子的稳定标识（X = status id）。用它把状态回写到页面上的按钮。
        unitId: (opts.unitId || (data.focus && data.focus.unitId) || (data.post && data.post.unitId) || '') + '',
        post: data.post ? JSON.parse(JSON.stringify(data.post)) : null,
        comments: JSON.parse(JSON.stringify(data.comments || [])),
        focus: data.focus ? JSON.parse(JSON.stringify(data.focus)) : null,
        context: data.context ? JSON.parse(JSON.stringify(data.context)) : null,
        isConversation: data.isConversation !== false
      };

      const entry = {
        id: id,
        day: day,
        kind: opts.kind || (data.focus && !data.focus.isRoot && !data.focus.isCard ? 'comment' : 'post'),
        status: 'queued',
        error: '',
        createdAt: Date.now(),
        finishedAt: 0,
        title: snapshot.titleOf || (snapshot.post && (snapshot.post.title || '')) || Text.cut(snapshot.post && snapshot.post.text || data.url, 50),
        author: (snapshot.post && (snapshot.post.author || snapshot.post.handle)) || '',
        snapshot: snapshot,
        analysis: '',
        images: []
      };
      // 评论条目的标题用评论内容
      if (entry.kind === 'comment' && snapshot.focus) {
        entry.title = Text.cut(snapshot.focus.text || '', 50);
        entry.author = snapshot.focus.author || '';
      }

      Vault.put(entry);
      await Vault.enqueue(entry);
      // 按钮立刻变成「排队中」
      if (snapshot.unitId) {
        Status.set(snapshot.unitId, 'queued', entry.id);
        Marks.setState(snapshot.unitId, 'queued', entry.id);
      }
      Vault.debugDump('after-submit');
      Worker.pump();
      return entry;
    },

    /**
     * 调度器：能同时跑几个就跑几个。
     *
     * 用户逛着帖，看到想分析的就点一下 —— 一次点三四条很常见。
     * 所以这里**不是排队等**，而是**并发跑**：
     * 每来一条就起一个任务，最多同时 CONFIG.MAX_CONCURRENT 个。
     *
     * 先清僵死：如果有条目卡在 running（上次页面没关干净、
     * 或上一轮超时没释放），把它放回 queued，否则它会永远占着位置，
     * 让后面的条目一直排不上。
     */
    pump() {
      Worker.requeueStuck();
      const limit = Math.max(1, Number(Settings.load().concurrency) || CONFIG.MAX_CONCURRENT);
      // ⚠️ 用队列快照遍历，不要用 while + nextQueued()。
      // 原因：Vault.update 是异步的（排进写队列），此刻队列里的 status
      // 还没变成 running，nextQueued() 会反复返回同一条 —— 那个 while
      // 会变成死循环把页面卡死。用快照 + Worker.active 同步占位就没这问题。
      const q = Vault.queue();
      for (let i = 0; i < q.length; i++) {
        if (Object.keys(Worker.active).length >= limit) {
          break;
        }
        const e = q[i];
        if (e.status === 'queued' && !Worker.active[e.id]) {
          Worker.startOne(e);
        }
      }
    },

    /** 起一个分析任务 */
    startOne(next) {
      Worker.active[next.id] = { startedAt: Date.now() };
      Vault.update(next.id, { status: 'running', startedAt: Date.now() });
      // 按钮变成「分析中」
      const runUnitId = next.snapshot && next.snapshot.unitId;
      if (runUnitId) {
        Status.set(runUnitId, 'running', next.id);
        Marks.setState(runUnitId, 'running', next.id);
      }

      Worker.process(next)
        .then(result => {
          Vault.update(next.id, {
            status: 'done',
            analysis: result.analysis || '',
            images: result.images || [],
            finishedAt: Date.now(),
            error: ''
          });
          Vault.debugDump('after-done');
          // 按钮变成「已分析」
          const doneUnitId = next.snapshot && next.snapshot.unitId;
          if (doneUnitId) {
            Status.set(doneUnitId, 'done', next.id);
            Marks.setState(doneUnitId, 'done', next.id);
          }
          Worker.notify('done', next.id);
        })
        .catch(error => {
          Logger.error('后台分析失败:', error);
          Worker.lastError = error.message;
          Vault.update(next.id, {
            status: 'failed',
            error: error.message,
            finishedAt: Date.now()
          });
          // 按钮变成「失败」
          const failUnitId = next.snapshot && next.snapshot.unitId;
          if (failUnitId) {
            Status.set(failUnitId, 'failed', next.id);
            Marks.setState(failUnitId, 'failed', next.id);
          }
          Worker.notify('failed', next.id);
        })
        .then(() => {
          // 用 then 的第二个参数兜底：catch 已经处理过错误，
          // 这里再兜一层，确保这个任务一定会被释放。
        }, () => {
          // 忽略（上面的 catch 已处理）
        })
        .then(() => {
          // 释放这个任务，然后看看还有没有能接着跑的
          delete Worker.active[next.id];
          setTimeout(() => Worker.pump(), 200);
        });
    },

    /** 跑一条：抓图（如果快照里有）+ 调网关 */
    async process(entry) {
      const snap = entry.snapshot || {};
      const settings = Settings.load();

      // 图片：从快照里的 media 重新取（存二进制太占地方）
      let images = [];
      const media = (snap.post && snap.post.media) || [];
      if (media.length && CONFIG.ANALYZE_IMAGES) {
        images = await Images.fetchAll(media);
      }

      const messages = PromptBuilder.build(snap, images);

      const entryId = entry.id;
      // 先广播「开始」，让一订阅到的人立刻看到「正在准备…」
      Worker.broadcast(entryId, 'start', { entry: entry });

      return new Promise((resolve, reject) => {
        // 硬超时兜底：网关的 Promise 在某些情况下可能永远不 settle
        // （通道静默挂起），那 Worker 会一直占着 running 状态，
        // 后面所有条目都卡在「排队中」不动。超时后强制放行。
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) {
            return;
          }
          settled = true;
          reject(new Error('分析超时（' + Math.round(CONFIG.GATEWAY.timeout / 1000) + ' 秒未返回）'));
        }, CONFIG.GATEWAY.timeout + 15000);

        Gateway.stream(
          messages,
          (delta, full, think) => {
            // 边跑边广播：谁在看这条，就实时渲染
            Worker.broadcast(entryId, 'delta', { full: full, think: think });
          },
          full => {
            if (settled) {
              return;
            }
            settled = true;
            clearTimeout(timer);
            Worker.broadcast(entryId, 'done', { full: full });
            resolve({ analysis: full, images: images.length, reasoning: '' });
          },
          err => {
            if (settled) {
              return;
            }
            settled = true;
            clearTimeout(timer);
            Worker.broadcast(entryId, 'error', { error: err });
            reject(err);
          }
        );
      });
    },

    /**
     * 把僵死在 running 的条目放回队列。
     * 判定：标记 running 超过 2 倍超时时间还没结果 = 僵死。
     */
    requeueStuck() {
      const q = Vault.queue();
      const stuck = [];
      q.forEach(e => {
        if (e.status === 'running' && e.startedAt && (Date.now() - e.startedAt) > CONFIG.GATEWAY.timeout * 2) {
          stuck.push(e.id);
        }
      });
      if (!stuck.length) {
        return;
      }
      Logger.warn('清理僵死的 running 条目：', stuck.join(', '));
      stuck.forEach(id => {
        const hit = Vault.find(id);
        if (hit) {
          Vault.update(id, { status: 'queued', error: '上次分析中断，已重新排队' });
        }
        const i = Vault.queue().findIndex(e => e.id === id);
        if (i !== -1) {
          const lq = Vault.queue();
          lq[i] = Object.assign({}, lq[i], { status: 'queued' });
          Vault.setQueue(lq);
        }
      });
    },

    /** 重试一条失败的 */
    retry(id) {
      const hit = Vault.find(id);
      if (!hit) {
        return;
      }
      Vault.update(id, { status: 'queued', error: '' });
      const q = Vault.queue();
      if (!q.find(e => e.id === id)) {
        Vault.enqueue(hit);
      }
      // 按钮回到「排队中」
      const uid = hit.snapshot && hit.snapshot.unitId;
      if (uid) {
        Status.set(uid, 'queued', id);
        Marks.setState(uid, 'queued', id);
      }
      Worker.pump();
    },

    /** 清掉已完成的队列记录（条目本身留在知识库里） */
    clearFinished() {
      const q = Vault.queue().filter(e => e.status === 'queued' || e.status === 'running');
      Vault.setQueue(q);
    }
  };

  // ==================================================================
  // 4. 提示词层：把抓取结果拼成 messages
  // ==================================================================
  const PromptBuilder = {
    render(template, vars) {
      return String(template || '').replace(/\{\{(\w+)\}\}/g, (all, key) => {
        return vars[key] === undefined ? all : vars[key];
      });
    },

    /** 把抓取结果转成可读的文本块 */
    postBlock(data) {
      const post = data.post || {};
      const lines = [];
      if (post.title) {
        lines.push('标题：' + post.title);
      }
      if (post.author || post.handle) {
        lines.push('作者：' + [post.author, post.handle ? '@' + post.handle : ''].filter(Boolean).join(' '));
      }
      if (post.createdAt) {
        lines.push('发布时间：' + post.createdAt);
      }
      lines.push('互动数据：' + this.statsText(post.stats));
      if (post.tags && post.tags.length) {
        lines.push('话题标签：' + post.tags.join('、'));
      }
      if (post.media && post.media.length) {
        lines.push('媒体：' + post.media.map(m => (m.type === 'video' ? '视频' : '图片')).join('、')
          + '（图片/视频内容本身不在文本里，仅作存在性提示）');
      }
      if (post.quote && post.quote.text) {
        lines.push('被引用的原帖：\n  ' + Text.clip(post.quote.text, 1500));
      }
      // 引用链接：正文里链出去的东西
      if (post.links && post.links.length) {
        const real = post.links.filter(l => !l.isAd);
        const ads = post.links.filter(l => l.isAd);
        if (real.length) {
          lines.push('');
          lines.push('正文里的外部链接（作者自己放进去的）：');
          real.slice(0, 8).forEach(l => {
            lines.push('- ' + (l.shown || l.url) + '  →  ' + l.url
              + (l.domain ? '（域名 ' + l.domain + '）' : ''));
          });
        }
        if (ads.length) {
          lines.push('');
          lines.push('平台投放的广告链接（不是作者引用的内容，是 X 插入的推广）：');
          ads.slice(0, 4).forEach(l => {
            lines.push('- ' + (l.domain || l.url) + (l.shown ? '（' + l.shown + '）' : ''));
          });
        }
      }
      if (post.card && post.card.title) {
        lines.push('');
        lines.push('链接卡片：' + post.card.title);
      }
      lines.push('');
      lines.push('正文：');
      lines.push(Text.clip(post.text || '（未取到正文）', CONFIG.MAX_POST_CHARS));
      return lines.join('\n');
    },

    /**
     * 引用链接那一节的写法提示。
     * 有链接时提醒模型：链接指向的域名本身也是信息（是交易所官网还是营销落地页），
     * 以及正文对链接内容的转述是否可能失真。
     */
    linksHint(data) {
      const post = data.post || {};
      const links = post.links || [];
      if (!links.length) {
        return '这条帖子没有给出外部链接。';
      }
      const real = links.filter(l => !l.isAd);
      const domains = [];
      real.forEach(l => {
        if (l.domain && domains.indexOf(l.domain) === -1) {
          domains.push(l.domain);
        }
      });
      const lines = [];
      if (!real.length) {
        lines.push('这条帖子只有平台投放的广告链接，没有作者自己放进去的外部链接。');
        lines.push('（如果正文在讲某件事，缺的正是可核查的原始出处 —— 请在「风险与盲区」里点出来。）');
        return lines.join('\n');
      }
      lines.push('这条帖子链出去了 ' + real.length + ' 个外部链接，指向 ' + domains.join('、') + '。');
      lines.push('请逐条说明：');
      lines.push('- 这个链接大概是什么（交易所数据页 / 官方公告 / 媒体文章 / 营销落地页 / 自己的社群），');
      lines.push('- 域名本身透露的信息（是不是链上浏览器、是不是能独立验证的原始出处）；');
      lines.push('- 正文对这个链接内容的转述，有没有可能是作者加上去的、而链接本身并不支持的说法。');
      lines.push('');
      lines.push('注意：你**没有**打开过这些链接（页内只给了链接文本），所以不能声称看过里面的内容。'
        + '对链接内容的任何判断都必须标注为推断，并写清「打开该链接才能确认」。');
      return lines.join('\n');
    },

    /**
     * 图片块：把抓到的图变成 OpenAI 的 image_url 内容块。
     * 同时在文字里标出「这是第几张图、作者配的 alt 是什么」，
     * 模型才知道这些图各自对应正文里的哪句话。
     */
    imageBlock(images) {
      if (!images || !images.length) {
        return [];
      }
      const blocks = [];
      const desc = images.map((im, i) => {
        const size = im.w && im.h ? '（' + im.w + '×' + im.h + '）' : '';
        return '第 ' + (i + 1) + ' 张图' + size + (im.alt ? '，作者标注：' + im.alt : '');
      }).join('；');
      blocks.push({
        type: 'text',
        text: '以下是这条帖子配的 ' + images.length + ' 张图片（' + desc + '）。'
          + '请把它们当成帖子内容的一部分来看：图里的文字、数据、图表、截图都要读出来并纳入分析；'
          + '如果图里的话与正文矛盾，或者正文根本没提图里的内容，指出来。'
      });
      images.forEach(im => {
        blocks.push({ type: 'image_url', image_url: { url: im.dataUrl } });
      });
      return blocks;
    },

    /** 互动数 → 可读文本。结构化对象优先，字符串原样保留（小红书那边是一整串） */
    statsText(stats) {
      if (!stats) {
        return '未取到';
      }
      if (typeof stats === 'string') {
        return stats || '未取到';
      }
      const parts = [];
      const map = [
        ['replies', '回复'], ['reposts', '转帖'], ['likes', '点赞'],
        ['bookmarks', '书签'], ['collects', '收藏'],
        ['comments', '评论'], ['views', '观看']
      ];
      map.forEach(([k, label]) => {
        if (stats[k] != null) {
          parts.push(label + ' ' + stats[k]);
        }
      });
      return parts.length ? parts.join('，') : '未取到';
    },

    commentBlock(comments, isConversation) {
      if (!comments || !comments.length) {
        return isConversation
          ? '（当前页面没有已加载的评论）'
          : '（当前页面上没有其它帖子）';
      }
      return comments.map((c, i) => {
        const head = [
          '#' + (i + 1),
          c.author ? '@' + c.author : '匿名',
          c.likes ? '赞 ' + c.likes : '',
          c.time ? c.time : ''
        ].filter(Boolean).join(' · ');
        let body = Text.clip(c.text || '', CONFIG.MAX_COMMENT_CHARS);
        if (c.replies && c.replies.length) {
          const rs = c.replies.map(r => '  ↳ ' + Text.clip(r.text, 300)).join('\n');
          body += '\n' + rs;
        }
        return head + '\n' + body;
      }).join('\n\n');
    },

    /**
     * 焦点上下文块。
     *
     * 用户在评论区点分析时，光把那条评论丢给模型是不够的 ——
     * 「我上次也这么干过，结果爆仓了」这句话，脱离被回复的帖子就是一句废话。
     * 所以这里把「谁说的、他在回谁、同层别人怎么回、下面还有谁接」一起给出去。
     */
    contextBlock(data) {
      const ctx = data.context;
      if (!ctx || !ctx.focus) {
        return '';
      }
      const lines = [];
      const f = ctx.focus;
      lines.push('## 我要分析的目标（这一条）');
      lines.push('作者：' + (f.author ? '@' + f.author : '匿名') + (f.handle && f.handle !== f.author ? ' (@' + f.handle + ')' : ''));
      if (f.time) {
        lines.push('时间：' + f.time);
      }
      if (f.likes) {
        lines.push('点赞：' + f.likes);
      }
      if (f.url) {
        lines.push('地址：' + f.url);
      }
      lines.push('层级：第 ' + (f.depth || 0) + ' 层（0 = 主帖，1 = 顶层评论，2+ = 回复某条评论）');
      lines.push('');
      lines.push('内容：');
      lines.push(Text.clip(f.text || '（无内容）', CONFIG.MAX_COMMENT_CHARS * 2));
      lines.push('');

      if (ctx.ancestors && ctx.ancestors.length) {
        lines.push('## 它上面的话（对话上文，按层级从外到内）');
        ctx.ancestors.forEach(a => {
          const tag = a.isRoot ? '主帖' : '上级评论';
          lines.push('【' + tag + ' · ' + (a.author ? '@' + a.author : '匿名') + (a.time ? ' · ' + a.time : '') + '】');
          lines.push(Text.clip(a.text || '', CONFIG.MAX_COMMENT_CHARS));
          if (a.quotes && a.quotes.length) {
            a.quotes.forEach(q => {
              lines.push('  ↪ 引用了 @' + (q.author || '匿名') + '：' + Text.clip(q.text || '', 400));
            });
          }
          lines.push('');
        });
      }

      if (ctx.quotes && ctx.quotes.length) {
        lines.push('## 它引用的原帖');
        ctx.quotes.forEach(q => {
          lines.push('@' + (q.author || '匿名') + (q.time ? ' · ' + q.time : '') + '：' + Text.clip(q.text || '', 600));
        });
        lines.push('');
      }

      if (ctx.siblings && ctx.siblings.length) {
        lines.push('## 同一层楼的其他回复（讨论氛围）');
        ctx.siblings.forEach((c) => {
          lines.push('- @' + (c.author || '匿名') + (c.likes ? '（赞 ' + c.likes + '）' : '') + '：' + Text.clip(c.text || '', 300));
        });
        lines.push('');
      }

      if (ctx.replyCount) {
        lines.push('（这条评论下面还有 ' + ctx.replyCount + ' 条回复，X 网页版默认不展开，未取到内容。）');
        lines.push('');
      }

      if (ctx.descendants && ctx.descendants.length) {
        lines.push('## 它下面收到的回复');
        ctx.descendants.forEach(c => {
          lines.push('- @' + (c.author || '匿名') + (c.likes ? '（赞 ' + c.likes + '）' : '') + '：' + Text.clip(c.text || '', 300));
        });
        lines.push('');
      }

      return lines.join('\n');
    },

    /**
     * 组装主分析的 messages。
     *
     * 两种模式：
     *   帖子模式 —— 分析主帖 + 评论区整体（默认，用户点浮动球时）
     *   评论模式 —— 用户点了某条评论的 ✦，分析的是**那一条评论**，
     *               但必须带上它的上文与同层讨论（点评论区的 ✦ 时）
     */
    build(data, images) {
      const settings = Settings.load();
      const ctx = data.context;
      const isCommentMode = !!(ctx && ctx.focus && !ctx.focus.isRoot);

      // 两种模式给不同的落笔提示，避免模型在评论模式下还在总结整条帖子。
      const hints = isCommentMode
        ? {
            conclusionHint: '一句话说清这条评论想表达什么、它的说法站不站得住。',
            summaryHint: '这条评论说了什么、它在回应上文哪一点、论证链条是什么。用要点。',
            riskHint: '这条评论的信息缺口在哪、它对上下文的引用是否成立、哪些结论不能从这条评论推出。'
          }
        : {
            conclusionHint: '一句话说清这条帖子到底是什么主张、值不值得信。',
            summaryHint: '主帖讲了什么、论证链条是什么。用要点，不要复述原文。',
            riskHint: '这条帖子的信息缺口在哪、被忽略的前提是什么、哪些结论不能从帖子里推出。'
          };

      const vars = {
        platform: data.platform,
        url: data.url,
        account: data.account,
        browserState: data.browserState,
        post: this.postBlock(data),
        commentCount: (data.comments || []).length,
        comments: this.commentBlock(data.comments, data.isConversation !== false),
        focusContext: this.contextBlock(data),
        mode: isCommentMode ? '评论分析' : '帖子分析',
        commentsTitle: data.isConversation === false
          ? '## 页面上其它帖子（' + (data.comments || []).length + ' 条，与本帖无对话关系）'
          : '## 评论区内容（' + (data.comments || []).length + ' 条）',
        insightTitle: data.isConversation === false
          ? '### 页面上其它帖子的观察（这些帖子彼此独立，不是对本帖的回应；不要把它们当评论共识）'
          : '### 评论区洞察',
        linksHint: this.linksHint(data),
        conclusionHint: hints.conclusionHint,
        summaryHint: hints.summaryHint,
        riskHint: hints.riskHint
      };
      const text = this.render(settings.userPrompt, vars);
      const imageBlocks = this.imageBlock(images);
      const userContent = imageBlocks.length
        ? [{ type: 'text', text: text }].concat(imageBlocks)
        : text;
      return [
        { role: 'system', content: settings.systemPrompt },
        { role: 'user', content: userContent }
      ];
    },

    /** 组装「对抗式复核」的 messages（带上第一份分析作为上下文） */
    buildVerify(analysisText) {
      const settings = Settings.load();
      return [
        { role: 'system', content: settings.systemPrompt },
        { role: 'user', content: '这是刚才的分析内容：\n\n' + analysisText },
        { role: 'user', content: settings.verify }
      ];
    }
  };

  // ==================================================================
  // 4.5 汇总层：把一天看的东西汇成一份清单
  // ------------------------------------------------------------------
  // 范围：**只做汇总，不做「化为己有」，更不替用户写稿子。**
  //
  // 输入：某一天攒下的 N 条已完成分析（含各自的事实核查表与评论区洞察）
  // 输出四小节，全部是「把当天的东西摆在一起看」：
  //   checklist  清单：每条一行（谁说的 · 讲了什么 · 链接）
  //   claims     需要留意的说法：判定为「页内无证据 / 矛盾 / 无法判断」的具体说法
  //   conflicts  互相矛盾的地方：不同条目之间真的冲突的那些
  //   gaps       我的知识缺口：哪些话题只是刷到、没真正懂
  //
  // 明确不做的事：不生成可发布的帖子、不写草稿、不给提纲、不代用户表达观点。
  // 那是另一件事，不在这个脚本的范围里。
  // ==================================================================
  const Digest = {
    KEY: 'digests',

    /** 取某天的汇总（没有就 null） */
    get(day) {
      const raw = Store.get(Digest.KEY, {});
      const map = (raw && typeof raw === 'object') ? raw : {};
      return map[day || Vault.todayKey()] || null;
    },

    /** 存某天的汇总 */
    set(day, value) {
      const raw = Store.get(Digest.KEY, {});
      const map = (raw && typeof raw === 'object') ? raw : {};
      map[day || Vault.todayKey()] = value;
      Store.set(Digest.KEY, map);
      return value;
    },

    /**
     * 汇总某一天。
     *
     * 这里只做一件事：把当天这些条目**汇总成一份可读的清单** ——
     * 每条一行（来源、作者、标题、事实核查里判定为「页内无证据 / 矛盾 / 无法判断」的点），
     * 再附一个「今天这些内容里，哪些说法互相冲突」的列表。
     *
     * 目的是让你一眼看完今天读过什么、哪些说法没被证实。
     * 不让 AI 代你写帖子 —— 那是另一回事。
     */
    async build(day) {
      const d = day || Vault.todayKey();
      const list = Vault.day(d).filter(e => e.status === 'done' && e.analysis);
      if (!list.length) {
        throw new Error(d + ' 没有已完成分析的条目');
      }
      const settings = Settings.load();

      const material = list.map((e, i) => {
        const lines = [];
        lines.push('=== 条目 ' + (i + 1) + ' ===');
        lines.push('作者：@' + (e.author || '未知') + (e.kind === 'comment' ? '（评论，附了所属帖子的上下文）' : ''));
        if (e.snapshot && e.snapshot.url) {
          lines.push('地址：' + e.snapshot.url);
        }
        lines.push('标题：' + (e.title || ''));
        lines.push('分析：');
        lines.push(Text.cut(e.analysis || '', 1500));
        lines.push('');
        return lines.join('\n');
      }).join('\n');

      const prompt = [
        '下面是 ' + d + ' 我读过的 ' + list.length + ' 条内容及其分析结果。',
        '请帮我做一份**当天的阅读清单汇总**，不要写成文章，也不要替我写观点。',
        '',
        '## 材料',
        material,
        '',
        '## 输出',
        '',
        '### 清单',
        '每条一行：序号 · @作者 · 一句话说明这条在讲什么 · 它的链接。',
        '',
        '### 需要留意的说法',
        '把所有判定为「页内无证据」「与页内信息矛盾」「无法判断」的**具体说法**挑出来列出来。',
        '每条写：谁说的 · 说了什么 · 缺什么证据。没有就说「没有」。',
        '',
        '### 互相矛盾的地方',
        '不同条目之间，哪些说法互相冲突、哪些指向不同结论。逐条列。',
        '注意：只有真的冲突才算，观点不同但都对的不算。没有就说「没有发现明显冲突」。',
        '',
        '### 我的知识缺口',
        '这一天读的内容里，哪些话题我明显只是刷到、没真正理解（用了哪些没解释的名词、哪些结论缺前提）。',
        '只列你从材料里看出来的，不要凭空猜。'
      ].join('\n');

      const messages = [
        { role: 'system', content: settings.systemPrompt },
        { role: 'user', content: prompt }
      ];

      const text = await new Promise((resolve, reject) => {
        Gateway.stream(
          messages,
          () => {},
          full => resolve(full),
          err => reject(err)
        );
      });

      const result = {
        day: d,
        createdAt: Date.now(),
        entryCount: list.length,
        text: text,
        checklist: extractSection(text, '清单'),
        claims: extractSection(text, '需要留意的说法'),
        conflicts: extractSection(text, '互相矛盾的地方'),
        gaps: extractSection(text, '我的知识缺口'),
        sources: list.map(e => ({
          id: e.id, author: e.author, url: e.snapshot && e.snapshot.url, title: e.title, kind: e.kind
        }))
      };
      Digest.set(d, result);
      Notifier.onDigest(d);
      return result;
    }
  };

  /**
   * 从 Markdown 里抽出某个小节的内容。
   *
   * 模型输出的小节标题写法不统一（### 清单 / ## 一、清单 / ### 1. 清单 /
   * #### 清单：），所以这里不按字面匹配，而是：
   *   1. 找到标题行里含有目标关键词的那一行
   *   2. 取它到下一个同级或更高级标题之间的内容
   * 关键词匹配放宽（去掉编号、标点、空白后再比）。
   */
  function extractSection(text, title) {
    const s = String(text || '');
    if (!s) {
      return '';
    }
    const lines = s.split('\n');
    const norm = t => String(t).replace(/[\s\u3000]/g, '').replace(/^[#\s]+/, '')
      .replace(/^[一二三四五六七八九十\d]+[、.．)）]*/, '').replace(/[:：]$/, '');
    const want = norm(title);

    let start = -1;
    let level = 0;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const m = line.match(/^(#{1,6})\s*(.*)$/);
      if (!m) {
        continue;
      }
      const head = norm(m[2]);
      if (head === want || (head && want && (head.indexOf(want) !== -1 || want.indexOf(head) !== -1))) {
        start = i + 1;
        level = m[1].length;
        break;
      }
    }
    if (start === -1) {
      return '';
    }
    let end = lines.length;
    for (let i = start; i < lines.length; i++) {
      const m = lines[i].match(/^(#{1,6})\s+/);
      if (m && m[1].length <= level) {
        end = i;
        break;
      }
    }
    return lines.slice(start, end).join('\n').trim();
  }

  // ==================================================================
  // 5. 网关层：调本机 magpie
  // ==================================================================
  const Gateway = {
    /** 把网关的原始报错翻成人能看懂的话 */
    explain(error) {
      const msg = String((error && error.message) || error || '');
      if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) {
        return '浏览器拦住了请求（跨域）。' +
          '油猴安装后由脚本自带的 GM_xmlhttpRequest 发请求，不会走这条路；' +
          '若是手动注入调试，请在 magpie 的「设置 → 网络与共享 → 网页」里把 ' +
          '当前站点（如 https://x.com）加进白名单。';
      }
      if (/doesn't answer the web page/i.test(msg)) {
        return 'magpie 拒绝了这个网页的请求。请在 magpie「设置 → 网络与共享 → 网页」里加入 ' +
          '当前站点域名，或在「设置」里填上网关密钥。';
      }
      if (/401|Unauthorized/i.test(msg)) {
        return '网关密钥无效或缺失。请在「设置」里填 magpie 的网关密钥（Gateway → Gateway keys）。';
      }
      if (/404/i.test(msg)) {
        return '网关地址不对或该模型不存在。请检查「设置」里的网关地址与模型名。';
      }
      if (/无法连接本机网关/.test(msg)) {
        return '连不上本机网关。请确认 magpie 正在运行（命令行：magpie serve --web=127.0.0.1:3430）。';
      }
      return msg;
    },

    /** 是否可用：先探 /v1/models */
    async ping(settings) {
      const base = (settings.gatewayBase || CONFIG.GATEWAY.base).replace(/\/+$/, '');
      const headers = { 'Content-Type': 'application/json' };
      const key = settings.gatewayKey || CONFIG.GATEWAY.key;
      if (key) {
        headers.Authorization = 'Bearer ' + key;
        headers['x-api-key'] = key;
      }
      const res = await this.raw('GET', base + '/v1/models', headers, null, 8000);
      return res;
    },

    /**
     * 请求通道：两条都能把 OpenAI SSE 流喂给同一个解析器。
     *
     *   gm    —— GM_xmlhttpRequest。油猴环境的主力通道：
     *            由扩展后台发请求，不受页面 CORS 与 https→http 混合内容限制。
     *   fetch —— 页面自身的 fetch。手动注入调试、或 GM 不可用时用；
     *            但会被 magpie 的 CORS 挡下，除非该站点在 magpie 的网页白名单里。
     *
     * 选通道的规矩：优先 GM；GM 报错时自动退回 fetch 再试一次，
     * 两条都不成才把错误抛给上层。
     */
    channels() {
      const list = [];
      if (typeof GM_xmlhttpRequest === 'function') {
        list.push('gm');
      }
      list.push('fetch');
      return list;
    },

    /** 底层非流式请求（探网关用） */
    raw(method, url, headers, body, timeout) {
      const data = body == null ? undefined : JSON.stringify(body);
      const attempts = this.channels();
      let lastError = null;

      const tryOne = index => {
        const channel = attempts[index];
        return this.rawVia(channel, method, url, headers, data, timeout || 30000)
          .catch(err => {
            lastError = err;
            if (index + 1 < attempts.length) {
              Logger.warn('通道 ' + channel + ' 失败，换 ' + attempts[index + 1] + '：', err.message);
              return tryOne(index + 1);
            }
            throw err;
          });
      };
      return tryOne(0);
    },

    rawVia(channel, method, url, headers, data, timeout) {
      return new Promise((resolve, reject) => {
        if (channel === 'gm') {
          GM_xmlhttpRequest({
            method: method,
            url: url,
            headers: headers,
            data: data,
            timeout: timeout,
            onload(res) {
              let json = null;
              try {
                json = JSON.parse(res.responseText);
              } catch (e) {
                json = null;
              }
              if (res.status >= 200 && res.status < 300) {
                resolve({ ok: true, status: res.status, json: json, text: res.responseText });
              } else {
                const msg = (json && json.error && json.error.message) || ('网关返回 HTTP ' + res.status);
                reject(new Error(msg));
              }
            },
            onerror() {
              reject(new Error('无法连接本机网关（' + url + '）：确认 magpie 正在运行'));
            },
            ontimeout() {
              reject(new Error('请求超时'));
            }
          });
          return;
        }

        fetch(url, { method: method, headers: headers, body: data })
          .then(async res => {
            const text = await res.text();
            let json = null;
            try {
              json = JSON.parse(text);
            } catch (e) {
              json = null;
            }
            if (res.ok) {
              resolve({ ok: true, status: res.status, json: json, text: text });
            } else {
              const msg = (json && json.error && json.error.message) || ('网关返回 HTTP ' + res.status);
              reject(new Error(msg));
            }
          })
          .catch(() => reject(new Error('无法连接本机网关（' + url + '）：确认 magpie 正在运行')));
      });
    },

    /**
     * 流式对话。onDelta(delta, full, reasoning) 逐段回调。
     * magpie 网关返回的是标准 OpenAI SSE。
     */
    stream(messages, onDelta, onDone, onError) {
      const settings = Settings.load();
      const base = (settings.gatewayBase || CONFIG.GATEWAY.base).replace(/\/+$/, '');
      const url = base + '/v1/chat/completions';
      const headers = { 'Content-Type': 'application/json' };
      const key = settings.gatewayKey || CONFIG.GATEWAY.key;
      if (key) {
        headers.Authorization = 'Bearer ' + key;
        headers['x-api-key'] = key;
      }
      const body = {
        model: settings.model || CONFIG.GATEWAY.model,
        messages: messages,
        max_tokens: settings.maxTokens || CONFIG.GATEWAY.maxTokens,
        stream: true
      };
      // 思考强度：不填就不传，让路由组自己决定
      const effort = String(settings.reasoningEffort || '').trim();
      if (effort) {
        body.reasoning_effort = effort;
      }

      const attempts = this.channels();
      let current = 0;
      let handle = null;

      /** 在一条通道上跑完整个流；失败就换下一条通道重试 */
      const runChannel = () => {
        const channel = attempts[current];
        const state = {
          full: '',
          reasoning: '',
          done: false,
          // 已经喂给解析器的字符数：GM 的流式回调里 responseText 是累积的，
          // 用它来只喂「新增的部分」，否则每来一块就重复累加一次。
          fedLength: 0,
          // SSE 增量解析的残留缓冲：网络分块可能把一行劈成两半，
          // 所以只处理「已经收到换行」的完整行，剩下的留在残包里等下一块。
          residual: ''
        };

        /** 吃掉一段文本（可能含多行），把完整的 data: 行解析掉 */
        const feed = text => {
          state.residual += text;
          const lines = state.residual.split('\n');
          // 最后一段可能还没收完，留到下一块
          state.residual = lines.pop();
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (!line || line.indexOf('data:') !== 0) {
              continue;
            }
            const payload = line.slice(5).trim();
            if (!payload || payload === '[DONE]') {
              continue;
            }
            let obj = null;
            try {
              obj = JSON.parse(payload);
            } catch (e) {
              continue;
            }
            const delta = obj.choices && obj.choices[0] && obj.choices[0].delta;
            if (!delta) {
              continue;
            }
            if (delta.reasoning_content) {
              state.reasoning += delta.reasoning_content;
              // 思考内容也要往上报，否则面板在正文出现前一直是空白，
              // 用户会以为脚本卡住了。
              if (onDelta) {
                onDelta('', state.full, state.reasoning);
              }
            }
            if (delta.content) {
              state.full += delta.content;
              if (onDelta) {
                onDelta(delta.content, state.full, state.reasoning);
              }
            }
          }
        };

        /** 收尾：把残留的最后一行也吃掉 */
        const flush = () => {
          if (state.residual) {
            feed('\n');
          }
        };

        const fail = err => {
          if (state.done) {
            return;
          }
          state.done = true;
          current += 1;
          if (current < attempts.length) {
            Logger.warn('通道 ' + channel + ' 失败：' + err.message + '，换 ' + attempts[current] + ' 再试');
            runChannel();
            return;
          }
          if (onError) {
            onError(err);
          }
        };

        if (channel === 'gm') {
          handle = GM_xmlhttpRequest({
            method: 'POST',
            url: url,
            headers: headers,
            data: JSON.stringify(body),
            timeout: CONFIG.GATEWAY.timeout,
            onload(res) {
              if (state.done) {
                return;
              }
              if (res.status < 200 || res.status >= 300) {
                state.done = true;
                const msg = '网关返回 HTTP ' + res.status;
                if (onError) {
                  onError(new Error(msg));
                }
                return;
              }
              // 注意：GM 的流式回调已经把 responseText 全量给过 onreadystatechange，
              // 这里只补「还没喂过的尾巴」，否则整篇会被重复累加。
              const whole = res.responseText || '';
              if (whole.length > state.fedLength) {
                feed(whole.slice(state.fedLength));
                state.fedLength = whole.length;
              }
              flush();
              state.done = true;
              if (onDone) {
                onDone(state.full, state.reasoning);
              }
            },
            onerror() {
              fail(new Error('无法连接本机网关（' + url + '）：确认 magpie 正在运行'));
            },
            ontimeout() {
              fail(new Error('请求超时'));
            },
            onreadystatechange(e) {
              // GM 的流式：readyState 3 表示收到部分数据，responseText 是累积的
              if (e.readyState === 3 && e.responseText) {
                const chunk = e.responseText;
                if (chunk.length > state.fedLength) {
                  feed(chunk.slice(state.fedLength));
                  state.fedLength = chunk.length;
                }
              }
            }
          });
          return;
        }

        // fetch + ReadableStream
        // 注意：页面里的 fetch 会被 magpie 的 CORS 挡下（除非该站点在白名单里），
        // 所以这里的失败提示要说清原因，别让用户以为是"AI 挂了"。
        const ctrl = new AbortController();
        fetch(url, { method: 'POST', headers: headers, body: JSON.stringify(body), signal: ctrl.signal })
          .then(async res => {
            if (!res.ok) {
              const t = await res.text();
              throw new Error('网关返回 HTTP ' + res.status + ' ' + t.slice(0, 200));
            }
            const reader = res.body.getReader();
            const decoder = new TextDecoder('utf-8');
            for (;;) {
              const { value, done: fin } = await reader.read();
              if (fin) {
                break;
              }
              feed(decoder.decode(value, { stream: true }));
            }
            flush();
            state.done = true;
            if (onDone) {
              onDone(state.full, state.reasoning);
            }
          })
          .catch(err => {
            if (state.done) {
              return;
            }
            fail(err && err.name === 'AbortError' ? new Error('请求超时') : err);
          });
      };

      runChannel();

      return { abort: () => {
        try {
          if (handle && typeof handle.abort === 'function') {
            handle.abort();
          }
        } catch (error) {
          /* 忽略 */
        }
      } };
    }
  };

  // ==================================================================
  // 4.6 导出层
  // ------------------------------------------------------------------
  // 攒下来的东西最终要能拿走。两种格式：
  //   md   人能读的（默认按天分节，含每条分析 + 当日汇总四小节）
  //   json 机器能读的（完整条目库，方便自己再加工）
  // ==================================================================
  const Exporter = {
    /** 某天的 Markdown */
    dayMarkdown(day) {
      const d = day || Vault.todayKey();
      const list = Vault.day(d);
      const digest = Digest.get(d);
      const out = [];
      out.push('# ' + d + ' 的阅读与思考');
      out.push('');
      out.push('共 ' + list.length + ' 条。');
      out.push('');

      if (digest) {
        out.push('## 当天汇总');
        out.push('');
        out.push('### 清单');
        out.push(digest.checklist || '');
        out.push('');
        out.push('### 需要留意的说法');
        out.push(digest.claims || '');
        out.push('');
        out.push('### 互相矛盾的地方');
        out.push(digest.conflicts || '');
        out.push('');
        out.push('### 我的知识缺口');
        out.push(digest.gaps || '');
        out.push('');
        out.push('---');
        out.push('');
      }

      out.push('## 逐条分析');
      out.push('');
      list.forEach((e, i) => {
        out.push('### ' + (i + 1) + '. ' + (e.title || '(无标题)'));
        out.push('');
        out.push('- 来源：' + (e.snapshot && e.snapshot.platform ? e.snapshot.platform : '') + ' · @' + (e.author || '未知')
          + (e.kind === 'comment' ? ' · 评论' : ''));
        if (e.snapshot && e.snapshot.url) {
          out.push('- 地址：' + e.snapshot.url);
        }
        out.push('- 状态：' + ({ queued: '准备中', running: '分析中', done: '已完成', failed: '失败' }[e.status] || e.status)
          + (e.error ? '（' + e.error + '）' : ''));
        out.push('');
        if (e.analysis) {
          out.push(e.analysis);
        } else {
          out.push('（无分析结果）');
        }
        out.push('');
      });
      return out.join('\n');
    },

    /** 全部数据的 JSON */
    allJson() {
      const days = Vault.days();
      const map = {};
      days.forEach(d => {
        map[d] = Vault.day(d);
      });
      const digests = Store.get(Digest.KEY, {}) || {};
      return JSON.stringify({
        exportedAt: new Date().toISOString(),
        version: CONFIG.VERSION,
        days: map,
        digests: digests
      }, null, 2);
    },

    /** 导出某天 */
    exportDay(day, format) {
      const d = day || Vault.todayKey();
      if (format === 'json') {
        DOM.download('apa-' + d + '.json', Exporter.allJson(), 'application/json;charset=utf-8');
        return;
      }
      DOM.download('apa-' + d + '.md', Exporter.dayMarkdown(d), 'text/markdown;charset=utf-8');
    },

    /** 导出全部 */
    exportAll(format) {
      if (format === 'json') {
        DOM.download('apa-all-' + Date.now() + '.json', Exporter.allJson(), 'application/json;charset=utf-8');
        return;
      }
      const days = Vault.days();
      const parts = days.map(d => Exporter.dayMarkdown(d)).join('\n\n---\n\n');
      DOM.download('apa-all-' + Date.now() + '.md', parts, 'text/markdown;charset=utf-8');
    }
  };

  // ==================================================================
  // 5.5 通知层
  // ------------------------------------------------------------------
  // 「后台跑着，用户在刷别的」——所以通知必须安静：
  //   - 不弹窗、不抢焦点、不挡视线
  //   - 只在角标上累加一个数字
  //   - 点开角标才看到明细
  // 汇总完成时才给一次更明显的提示（那是有价值的动作）。
  // ==================================================================
  const Notifier = {
    BELL_ID: 'apa-bell',
    unseen: 0,
    log: [],

    /** 记一条通知 */
    push(kind, entryId, text) {
      if (Settings.load().notifyEnabled === false) {
        return;
      }
      Notifier.unseen += 1;
      Notifier.log.unshift({ kind: kind, entryId: entryId || '', text: text || '', at: Date.now() });
      if (Notifier.log.length > 100) {
        Notifier.log.pop();
      }
      Notifier.render();
    },

    /** 后台完成/失败回调（Worker 调） */
    onWorker(kind, entryId) {
      const hit = Vault.find(entryId);
      const title = hit ? Text.cut(hit.title || '', 28) : '';
      if (kind === 'done') {
        Notifier.push('done', entryId, '分析完成：' + title);
      } else {
        Notifier.push('failed', entryId, '分析失败：' + title + (hit && hit.error ? '（' + hit.error + '）' : ''));
      }
    },

    /** 汇总完成（更有价值，给更明显的提示） */
    onDigest(day) {
      Notifier.push('digest', day, '今日汇总已生成：' + day);
    },

    render() {
      let bell = document.getElementById(Notifier.BELL_ID);
      if (!bell) {
        bell = DOM.create('div', { id: Notifier.BELL_ID, className: 'apa-bell' });
        bell.innerHTML = '<span class="apa-bell-dot"></span><span class="apa-bell-num">0</span>';
        DOM.mount(bell);
        DOM.on(bell, 'click', () => {
          Notifier.unseen = 0;
          Notifier.render();
          UI.openPanel('vault');
        });
      }
      const num = bell.querySelector('.apa-bell-num');
      if (num) {
        num.textContent = String(Notifier.unseen);
      }
      bell.style.display = Notifier.unseen > 0 ? 'flex' : 'none';
    },

    /** 通知列表（面板里显示） */
    list() {
      return Notifier.log.slice(0, 40);
    }
  };

  // ==================================================================
  // 6. UI 层
  // ==================================================================
  const UI_CSS = `
    /* ---- 主题变量 ----------------------------------------------------
     * 跟随系统外观（macOS 的浅色/深色）。系统切了，界面立刻跟着变，
     * 不需要刷新、不需要手动切换。
     * 颜色语义：
     *   --bg        面板底色
     *   --bg-soft   次级底色（表头、卡片、输入框）
     *   --bg-deep   更深的底色（代码块、折叠区）
     *   --fg        正文
     *   --fg-dim    次要文字
     *   --fg-mute   更弱的文字
     *   --line      描边
     *   --line-soft 更弱的描边
     *   --brand     主题色（紫）
     *   --warn      强调色（黄）
     *   --ok / --err
     * --------------------------------------------------------------- */
    #${PANEL_ID},#${FLOAT_ID},.apa-bell,.apa-toast,.apa-mark,#apa-version{
      --bg:#ffffff; --bg-soft:#f4f5f7; --bg-deep:#eceef1;
      --fg:#0f1419; --fg-dim:#536471; --fg-mute:#8b98a5;
      --line:#d7dce1; --line-soft:#e6e9ec;
      --brand:#6a4bf0; --brand-soft:rgba(106,75,240,.10); --link:#0969da;
      --warn:#b8860b; --warn-soft:rgba(184,134,11,.10);
      --ok:#1a7f4b; --err:#c62828;
      --shadow:0 24px 60px rgba(15,20,25,.18);
      --glass:rgba(255,255,255,.88);
      --glass-line:rgba(15,20,25,.10);
    }
    @media (prefers-color-scheme: dark){
      #${PANEL_ID},#${FLOAT_ID},.apa-bell,.apa-toast,.apa-mark,#apa-version{
        --bg:#16181c; --bg-soft:#1c1f23; --bg-deep:#111316;
        --fg:#e7e9ea; --fg-dim:#a8b3bc; --fg-mute:#71767b;
        --line:#2f3336; --line-soft:#22262b;
        --brand:#7c5cff; --brand-soft:rgba(124,92,255,.14); --link:#6cb6ff;
        --warn:#f5c518; --warn-soft:rgba(245,197,24,.10);
        --ok:#2ecc71; --err:#f4212e;
        --shadow:0 24px 60px rgba(0,0,0,.65);
        --glass:rgba(15,20,25,.94);
        --glass-line:rgba(124,92,255,.5);
      }
    }

    /* ---- 图标行对齐 ------------------------------------------------
     * X 帖子右上角有一排图标（收藏 xb-star / 下载 xmd-dl），
     * 它们的 top 只有 6px，跟左边 40px 高的头像看起来没对齐。
     * 这里给这一排整体加一个下移偏移，让它跟头像的视觉中心对上。
     *
     * 不改 X 自己的 class（升级会失效），只做一层偏移。
     * --apa-row-top 跟着一起动，所以我们的 ✦ 永远跟它们同一行。
     * ------------------------------------------------------------- */
    .apa-host-post{position:relative}

    /* ---- 左栏目录树 ------------------------------------------------
     * 天 → 当天分析过哪些帖子 → 每条有已读/未读
     * ------------------------------------------------------------- */
    #${PANEL_ID} .apa-toc-day{margin-bottom:4px}
    #${PANEL_ID} .apa-toc-day>summary{cursor:pointer;list-style:none;user-select:none;
      display:flex;align-items:center;gap:6px;padding:7px 8px;border-radius:7px;font-size:12.5px;
      color:var(--fg);font-weight:600}
    #${PANEL_ID} .apa-toc-day>summary::-webkit-details-marker{display:none}
    #${PANEL_ID} .apa-toc-day>summary:hover{background:var(--bg-soft)}
    #${PANEL_ID} .apa-toc-day>summary:before{content:"▸";color:var(--brand);font-size:10px;flex:none}
    #${PANEL_ID} .apa-toc-day[open]>summary:before{content:"▾"}
    #${PANEL_ID} .apa-toc-day[open]>summary{background:var(--bg-soft)}
    #${PANEL_ID} .apa-toc-date{color:var(--fg)}
    #${PANEL_ID} .apa-toc-count{margin-left:auto;font-size:10.5px;color:var(--fg-mute);font-weight:400;
      display:flex;align-items:center;gap:5px}
    /* 未读数：一个实心小点 + 数字 */
    #${PANEL_ID} .apa-toc-unread{background:var(--warn);color:#fff;border-radius:999px;
      padding:0 5px;font-size:10px;line-height:15px;min-width:15px;text-align:center;font-weight:600}
    #${PANEL_ID} .apa-toc-items{margin:2px 0 8px 6px;padding-left:7px;border-left:1px solid var(--line)}
    #${PANEL_ID} .apa-toc-item{display:flex;align-items:flex-start;gap:6px;padding:5px 7px;border-radius:6px;
      cursor:pointer;font-size:12px;line-height:1.45;color:var(--fg-dim)}
    #${PANEL_ID} .apa-toc-item:hover{background:var(--bg-soft);color:var(--fg)}
    #${PANEL_ID} .apa-toc-item.on{background:var(--brand-soft);color:var(--fg)}
    #${PANEL_ID} .apa-toc-item.read{color:var(--fg-mute)}
    #${PANEL_ID} .apa-toc-item .apa-dot{flex:none;width:7px;height:7px;border-radius:50%;
      margin-top:5px;background:var(--warn)}
    #${PANEL_ID} .apa-toc-item.read .apa-dot{background:transparent;border:1.5px solid var(--fg-mute)}
    #${PANEL_ID} .apa-toc-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;
      display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;word-break:break-word}
    #${PANEL_ID} .apa-toc-meta{font-size:10.5px;color:var(--fg-mute);margin-top:2px;
      display:flex;gap:6px;align-items:center}
    #${PANEL_ID} .apa-toc-badge{font-size:10px;padding:0 5px;border-radius:999px;border:1px solid var(--line);
      color:var(--fg-mute);flex:none}
    #${PANEL_ID} .apa-toc-badge.state-done{color:var(--ok);border-color:var(--ok)}
    #${PANEL_ID} .apa-toc-badge.state-failed{color:var(--err);border-color:var(--err)}
    #${PANEL_ID} .apa-toc-badge.state-running{color:var(--warn);border-color:var(--warn)}
    #${PANEL_ID} .apa-toc-empty{padding:10px 8px;color:var(--fg-mute);font-size:11.5px;line-height:1.6}

    /* ---- 设置面板分节导航 ---------------------------------------- */
    #${PANEL_ID} .apa-set-nav{display:flex;gap:4px;padding:10px 20px 0;border-bottom:1px solid var(--line);
      flex:none;flex-wrap:wrap}
    #${PANEL_ID} .apa-set-nav span{padding:6px 13px;border-radius:8px;cursor:pointer;font-size:12.5px;
      color:var(--fg-mute);border:1px solid transparent}
    #${PANEL_ID} .apa-set-nav span:hover{color:var(--fg)}
    #${PANEL_ID} .apa-set-nav span.active{color:var(--brand);background:var(--brand-soft);
      border-color:var(--brand);font-weight:600}
    #${PANEL_ID} .apa-set-sec{display:none}
    #${PANEL_ID} .apa-set-sec.on{display:block}

    /* ---- 提示词预设管理 ---------------------------------------- */
    #${PANEL_ID} .apa-preset-bar{display:flex;align-items:center;gap:6px;margin-bottom:10px;
      flex-wrap:wrap}
    #${PANEL_ID} .apa-preset-bar select{flex:1;min-width:180px}
    #${PANEL_ID} .apa-preset-list{margin:6px 0 14px;border:1px solid var(--line);border-radius:9px;
      overflow:hidden}
    #${PANEL_ID} .apa-preset-row{display:flex;align-items:center;gap:8px;padding:7px 10px;
      font-size:12.5px;border-bottom:1px solid var(--line-soft)}
    #${PANEL_ID} .apa-preset-row:last-child{border-bottom:none}
    #${PANEL_ID} .apa-preset-row.on{background:var(--brand-soft)}
    #${PANEL_ID} .apa-preset-row .nm{font-weight:600;flex:none}
    #${PANEL_ID} .apa-preset-row .ds{color:var(--fg-mute);font-size:11.5px;flex:1;min-width:0;
      overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    #${PANEL_ID} .apa-preset-row .tag{font-size:10px;padding:0 5px;border-radius:999px;
      border:1px solid var(--line);color:var(--fg-mute);flex:none}
    #${PANEL_ID} .apa-preset-row .tag.on{color:var(--brand);border-color:var(--brand)}
    #${PANEL_ID} .apa-preset-name{width:100%;margin-bottom:8px}
    #${PANEL_ID} .apa-preset-hint{font-size:11.5px;color:var(--fg-mute);margin:-2px 0 10px;
      line-height:1.6}

    /* 版本角标：跟随系统外观 */
    #apa-version{color:var(--brand);background:var(--glass);border:1px solid var(--glass-line)}

    /* ---- 滚动条：细窄、圆角、hover 变色 ---------------------- */
    #${PANEL_ID} *::-webkit-scrollbar{width:10px;height:10px}
    #${PANEL_ID} *::-webkit-scrollbar-track{background:transparent}
    #${PANEL_ID} *::-webkit-scrollbar-thumb{background:var(--line);border-radius:999px;
      border:3px solid transparent;background-clip:content-box}
    #${PANEL_ID} *::-webkit-scrollbar-thumb:hover{background:var(--fg-mute);background-clip:content-box;
      border:2px solid transparent}
    #${PANEL_ID} *::-webkit-scrollbar-corner{background:transparent}
    #${PANEL_ID} .apa-out,#${PANEL_ID} .apa-left-body,#${PANEL_ID} .apa-set-body,
    #${PANEL_ID} .apa-out details.apa-thinking .apa-source,#${PANEL_ID} .apa-out pre{
      scrollbar-width:thin;scrollbar-color:var(--line) transparent}
    #${PANEL_ID} .apa-out::-webkit-scrollbar,#${PANEL_ID} .apa-left-body::-webkit-scrollbar{
      width:10px;height:10px}

    #${FLOAT_ID}{position:fixed;right:18px;bottom:96px;z-index:2147483000;display:flex;flex-direction:column;gap:8px;
      user-select:none;-webkit-user-select:none}
    #${FLOAT_ID} .apa-btn{width:46px;height:46px;border-radius:50%;background:var(--glass);
      color:var(--fg);border:1px solid var(--line);display:flex;align-items:center;justify-content:center;
      font-size:21px;line-height:1;cursor:pointer;box-shadow:0 6px 20px rgba(15,20,25,.18);
      transition:transform .15s ease,box-shadow .15s ease,background .15s ease,color .15s ease}
    #${FLOAT_ID} .apa-btn:hover{transform:scale(1.08);box-shadow:0 8px 26px rgba(15,20,25,.24)}
    #${FLOAT_ID} .apa-btn.apa-main{color:var(--brand);border-color:var(--brand)}
    #${FLOAT_ID} .apa-btn.apa-main:hover{box-shadow:0 8px 26px var(--brand-soft)}
    #${FLOAT_ID} .apa-btn.apa-main.busy{color:var(--warn);border-color:var(--warn)}
    #${FLOAT_ID} .apa-btn.apa-main.on{background:var(--brand);color:#fff;border-color:var(--brand)}
    /* 每条帖子/评论旁边的 ✦ 按钮 */
    /* ✦ 与 X 原生的「收藏 / 下载」图标排成一行：
       X 那两个用 right:86px / right:118px，间距 32px，
       所以我们排到收藏右边 = right:54px，top 与它们一致。 */
    .apa-mark{position:absolute;top:6px;right:54px;z-index:5;width:26px;height:26px;
      border-radius:50%;border:1px solid var(--glass-line);background:var(--glass);color:var(--brand);font-size:14px;
      line-height:1;display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0;
      transition:opacity .15s ease,transform .12s ease,background .15s ease,color .15s ease}
    .apa-mark:hover{background:var(--brand-soft);transform:scale(1.14);color:var(--brand)}
    .apa-mark.on{background:var(--brand);color:#fff;border-color:var(--brand);opacity:1!important}
    .apa-mark.busy{color:var(--warn);border-color:var(--warn)}

    /* ---- 状态图标：一个帖子一个状态，一眼看得出来 ----
       未分析 ✦ · 准备中 ◔ · 分析中 ⟳ · 已分析 ✓ · 失败 !
       已分析的用绿色实心，未分析是紫色描边，区别一眼可见。 */
    .apa-mark[data-state="queued"]{color:var(--warn);border-color:var(--warn)}
    .apa-mark[data-state="running"]{color:var(--warn);border-color:var(--warn)}
    .apa-mark[data-state="running"] .apa-glyph{animation:apa-spin 1s linear infinite;display:inline-block}
    .apa-mark[data-state="done"]{color:#fff;background:var(--ok);border-color:var(--ok)}
    .apa-mark[data-state="done"]:hover{background:var(--ok);color:#fff}
    .apa-mark[data-state="failed"]{color:var(--err);border-color:var(--err)}
    .apa-mark[data-state="failed"]:hover{background:var(--err);color:#fff}
    @keyframes apa-spin{to{transform:rotate(360deg)}}
    /* ✦ 常显（跟 X 原生的收藏 / 下载一样一直可见） */
    .apa-host{position:relative}
    /* 评论里的 ✦：贴在评论块自己的右上角，不参与主帖那一排的偏移 */
    .apa-host:not(.apa-host-post) > .apa-mark{right:6px;top:2px;width:22px;height:22px;font-size:12px}

    /* 后台完成通知的角标（安静，不弹窗） */
    .apa-bell{position:fixed;right:18px;bottom:152px;z-index:2147483001;display:none;align-items:center;
      gap:5px;padding:5px 11px;border-radius:999px;background:var(--glass);border:1px solid var(--warn);
      color:var(--warn);font-size:12px;cursor:pointer;box-shadow:0 4px 14px rgba(15,20,25,.16)}
    .apa-bell:hover{background:var(--warn-soft)}
    .apa-bell-dot{width:7px;height:7px;border-radius:50%;background:var(--warn);display:block}

    /* 知识库面板 */
    #${PANEL_ID} .apa-vault-head{display:flex;align-items:center;justify-content:space-between;
      gap:14px;flex-wrap:wrap;padding-bottom:12px;border-bottom:1px solid var(--line);margin-bottom:12px}
    #${PANEL_ID} .apa-vault-stats{display:flex;gap:16px;flex-wrap:wrap}
    #${PANEL_ID} .apa-vault-stats>div{display:flex;flex-direction:column;align-items:center;min-width:52px}
    #${PANEL_ID} .apa-vault-stats b{font-size:19px;color:var(--brand);line-height:1.2}
    #${PANEL_ID} .apa-vault-stats span{font-size:11px;color:var(--fg-mute);margin-top:2px}
    #${PANEL_ID} .apa-vault-actions{display:flex;gap:6px;flex-wrap:wrap}
    #${PANEL_ID} .apa-vault-day{border:1px solid var(--line);border-radius:10px;margin-bottom:10px;
      background:var(--bg-deep);overflow:hidden}
    #${PANEL_ID} .apa-vault-day>summary{cursor:pointer;padding:10px 13px;font-size:13px;color:var(--warn);
      background:var(--bg-soft);list-style:none;user-select:none}
    #${PANEL_ID} .apa-vault-day>summary::-webkit-details-marker{display:none}
    #${PANEL_ID} .apa-vault-day>summary:before{content:"▸ ";color:var(--brand)}
    #${PANEL_ID} .apa-vault-day[open]>summary:before{content:"▾ "}
    #${PANEL_ID} .apa-vault-digest{padding:11px 13px;border-bottom:1px solid var(--line-soft)}
    #${PANEL_ID} .apa-vault-sub{font-size:12px;color:var(--brand);margin:10px 0 5px;font-weight:600}
    #${PANEL_ID} .apa-vault-sub:first-child{margin-top:0}
    #${PANEL_ID} .apa-vault-items{padding:4px 13px 12px}
    #${PANEL_ID} .apa-vault-item{border-left:2px solid var(--line);padding:9px 0 9px 11px;margin-top:9px}
    #${PANEL_ID} .apa-vault-item-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:11.5px}
    #${PANEL_ID} .apa-badge{padding:1px 7px;border-radius:999px;font-size:10.5px;border:1px solid var(--line);
      color:var(--fg-dim)}
    #${PANEL_ID} .apa-badge-done{color:var(--ok);border-color:var(--ok)}
    #${PANEL_ID} .apa-badge-running{color:var(--warn);border-color:var(--warn)}
    #${PANEL_ID} .apa-badge-failed{color:var(--err);border-color:var(--err)}
    #${PANEL_ID} .apa-vault-kind{color:var(--brand)}
    #${PANEL_ID} .apa-vault-author{color:var(--fg-dim)}
    #${PANEL_ID} .apa-vault-time{color:var(--fg-mute);margin-left:auto}
    #${PANEL_ID} .apa-vault-item-title{font-size:13px;margin-top:5px;line-height:1.5}
    #${PANEL_ID} .apa-vault-err{color:var(--err);font-size:12px;margin-top:5px}
    #${PANEL_ID} .apa-vault-item-analysis{margin-top:7px;font-size:12.5px;color:var(--fg-dim)}
    #${PANEL_ID} .apa-vault-item-analysis h1,#${PANEL_ID} .apa-vault-item-analysis h2,
    #${PANEL_ID} .apa-vault-item-analysis h3{font-size:13px;margin:.7em 0 .3em}
    #${PANEL_ID} .apa-vault-item-analysis table{font-size:11.5px}
    #${PANEL_ID} .apa-vault-item-analysis th,#${PANEL_ID} .apa-vault-item-analysis td{padding:4px 6px}

    .apa-toast{position:fixed;left:50%;bottom:40px;transform:translateX(-50%);z-index:2147483600;
      background:var(--glass);color:var(--fg);border:1px solid var(--glass-line);
      padding:10px 20px;border-radius:999px;font-size:14px;opacity:0;transition:opacity .2s ease;
      box-shadow:0 8px 24px rgba(15,20,25,.18);max-width:80vw;text-align:center;pointer-events:none}
    .apa-toast.show{opacity:1}

    #${PANEL_ID}{position:fixed;inset:0;z-index:2147483400;display:none;align-items:center;justify-content:center;
      font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--fg)}
    #${PANEL_ID} .apa-mask{position:absolute;inset:0;background:rgba(0,0,0,.45)}
    #${PANEL_ID} .apa-panel{position:relative;width:min(96vw,1180px);height:min(90vh,860px);
      background:var(--bg);border:1px solid var(--line);border-radius:16px;display:flex;flex-direction:column;
      overflow:hidden;box-shadow:var(--shadow)}
    #${PANEL_ID} .apa-head{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid var(--line);
      flex-wrap:wrap}
    #${PANEL_ID} .apa-title{font-size:16px;font-weight:600;color:var(--brand)}
    #${PANEL_ID} .apa-sub{color:var(--fg-mute);font-weight:400;font-size:12px}
    #${PANEL_ID} .apa-head-actions{margin-left:auto;display:flex;gap:6px;flex-wrap:wrap}
    #${PANEL_ID} button{font:inherit;cursor:pointer;border-radius:8px;border:1px solid var(--line);background:var(--bg-soft);
      color:var(--fg);padding:6px 11px;line-height:1;display:inline-flex;align-items:center;justify-content:center;gap:5px;
      transition:background .15s ease,border-color .15s ease}
    #${PANEL_ID} button:hover:not(:disabled){background:var(--bg-soft);border-color:var(--fg-mute)}
    #${PANEL_ID} button:disabled{opacity:.45;cursor:not-allowed}
    #${PANEL_ID} button.primary{background:var(--brand);border-color:var(--brand);color:#fff;font-weight:600}
    #${PANEL_ID} button.primary:hover:not(:disabled){filter:brightness(1.08)}
    #${PANEL_ID} button.on{background:var(--brand);color:#fff;border-color:var(--brand)}
    #${PANEL_ID} .apa-body{flex:1;display:flex;min-height:0}
    #${PANEL_ID} .apa-left{width:330px;flex:none;border-right:1px solid var(--line);display:flex;flex-direction:column;
      min-height:0}
    #${PANEL_ID} .apa-left-head{padding:10px 12px;border-bottom:1px solid var(--line-soft);font-size:12px;color:var(--fg-mute);
      display:flex;justify-content:space-between;align-items:center;gap:8px}
    #${PANEL_ID} .apa-left-body{flex:1;overflow-y:auto;padding:12px}
    #${PANEL_ID} .apa-right{flex:1;display:flex;flex-direction:column;min-height:0}
    /* 抓取预览：收在右栏顶部的一条窄条里，要看才展开 */
    #${PANEL_ID} .apa-preview{display:none;flex:none;max-height:46%;overflow-y:auto;
      border-bottom:1px solid var(--line);padding:12px 18px;background:var(--bg-soft)}
    #${PANEL_ID} .apa-out{flex:1;overflow-y:auto;padding:18px 22px;line-height:1.75}
    #${PANEL_ID} .apa-out h1,#${PANEL_ID} .apa-out h2,#${PANEL_ID} .apa-out h3,#${PANEL_ID} .apa-out h4{
      color:var(--brand);margin:1.4em 0 .6em;line-height:1.4}
    #${PANEL_ID} .apa-out h1{font-size:20px}#${PANEL_ID} .apa-out h2{font-size:17px}
    #${PANEL_ID} .apa-out h3{font-size:15px}#${PANEL_ID} .apa-out h4{font-size:14px}
    #${PANEL_ID} .apa-out p{margin:.55em 0}
    #${PANEL_ID} .apa-out ul,#${PANEL_ID} .apa-out ol{margin:.5em 0 .5em 1.4em}
    #${PANEL_ID} .apa-out li{margin:.25em 0}
    #${PANEL_ID} .apa-out blockquote{margin:.6em 0;padding:.4em .9em;border-left:3px solid var(--brand);
      color:var(--fg-dim);background:var(--brand-soft)}
    #${PANEL_ID} .apa-out code{background:var(--bg-soft);padding:1px 5px;border-radius:4px;font-size:12.5px;
      font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
    #${PANEL_ID} .apa-out pre{background:var(--bg-deep);border:1px solid var(--line);border-radius:8px;padding:12px;
      overflow-x:auto}
    #${PANEL_ID} .apa-out pre code{background:none;padding:0}
    #${PANEL_ID} .apa-out table{border-collapse:collapse;width:100%;margin:.8em 0;font-size:13px}
    #${PANEL_ID} .apa-out th,#${PANEL_ID} .apa-out td{border:1px solid var(--line);padding:7px 9px;text-align:left;
      vertical-align:top}
    #${PANEL_ID} .apa-out th{background:var(--bg-soft);color:var(--warn);font-weight:600}
    #${PANEL_ID} .apa-out tr:nth-child(even) td{background:var(--line-soft)}
    #${PANEL_ID} .apa-out a{color:var(--link)}
    #${PANEL_ID} .apa-out hr{border:none;border-top:1px solid var(--line);margin:1.2em 0}
    #${PANEL_ID} .apa-out .apa-cursor{display:inline-block;width:7px;height:15px;background:var(--brand);
      vertical-align:-2px;animation:apa-blink 1s steps(2) infinite}
    #${PANEL_ID} .apa-out details.apa-thinking{margin:0 0 16px;border:1px solid var(--line);border-radius:9px;
      background:var(--bg-deep);overflow:hidden}
    #${PANEL_ID} .apa-out details.apa-thinking>summary{cursor:pointer;padding:8px 12px;font-size:12.5px;
      color:var(--fg-dim);background:var(--bg-soft);list-style:none;user-select:none}
    #${PANEL_ID} .apa-out details.apa-thinking>summary::-webkit-details-marker{display:none}
    #${PANEL_ID} .apa-out details.apa-thinking>summary:before{content:"▸ ";color:var(--brand)}
    #${PANEL_ID} .apa-out details.apa-thinking[open]>summary:before{content:"▾ "}
    #${PANEL_ID} .apa-out details.apa-thinking .apa-source{padding:10px 12px;color:var(--fg-dim);font-size:12px;
      max-height:280px;overflow-y:auto}
    @keyframes apa-blink{0%,50%{opacity:1}51%,100%{opacity:0}}
    #${PANEL_ID} .apa-empty{color:var(--fg-mute);padding:40px 10px;text-align:center}
    #${PANEL_ID} .apa-meta{background:var(--bg-soft);border:1px solid var(--line);border-radius:10px;padding:10px 12px;
      margin-bottom:12px;font-size:12.5px;line-height:1.7}
    #${PANEL_ID} .apa-meta b{color:var(--warn);font-weight:600}
    #${PANEL_ID} .apa-meta .k{color:var(--fg-mute)}
    #${PANEL_ID} .apa-status{font-size:12px;color:var(--fg-mute);margin-top:8px}
    #${PANEL_ID} .apa-status.err{color:var(--err)}
    #${PANEL_ID} .apa-status.ok{color:var(--ok)}
    #${PANEL_ID} .apa-source{font-size:12.5px;line-height:1.7;color:var(--fg-dim);white-space:pre-wrap;
      word-break:break-word}
    #${PANEL_ID} .apa-tabs{display:flex;gap:4px;padding:8px 12px;border-bottom:1px solid var(--line);
      font-size:12px;align-items:center}
    #${PANEL_ID} .apa-tab{padding:5px 11px;border-radius:7px;cursor:pointer;color:var(--fg-mute);border:1px solid transparent}
    #${PANEL_ID} .apa-tab.active{color:var(--fg);background:var(--bg-soft);border-color:var(--line)}
    #${PANEL_ID} .apa-scroll{overflow-y:auto}
    #${PANEL_ID} .apa-settings{position:absolute;inset:0;background:var(--bg);display:none;flex-direction:column;z-index:3}
    #${PANEL_ID} .apa-settings.open{display:flex}
    #${PANEL_ID} .apa-set-body{flex:1;overflow-y:auto;padding:16px 20px}
    #${PANEL_ID} .apa-field{margin-bottom:14px}
    #${PANEL_ID} .apa-field label{display:block;font-size:12.5px;color:var(--fg-dim);margin-bottom:5px}
    #${PANEL_ID} .apa-field input,#${PANEL_ID} .apa-field textarea,#${PANEL_ID} .apa-field select{
      width:100%;background:var(--bg-soft);border:1px solid var(--line);border-radius:8px;color:var(--fg);
      padding:8px 10px;font:13px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;outline:none}
    #${PANEL_ID} .apa-field input:focus,#${PANEL_ID} .apa-field textarea:focus{border-color:var(--brand)}
    #${PANEL_ID} .apa-field textarea{resize:vertical;min-height:150px;font-family:ui-monospace,Menlo,monospace;
      font-size:12px;line-height:1.6}
    #${PANEL_ID} .apa-field .hint{font-size:11.5px;color:var(--fg-mute);margin-top:4px}
    #${PANEL_ID} .apa-set-foot{padding:12px 20px;border-top:1px solid var(--line);display:flex;gap:8px;justify-content:flex-end}
    #${PANEL_ID} .apa-check{color:var(--ok);font-size:12px;margin-left:8px}
    #${PANEL_ID} .apa-history-item{border:1px solid var(--line);border-radius:9px;padding:9px 11px;margin-bottom:8px;
      cursor:pointer;font-size:12.5px}
    #${PANEL_ID} .apa-history-item:hover{background:var(--bg-soft)}
    #${PANEL_ID} .apa-history-item .t{color:var(--fg-mute);font-size:11.5px;margin-top:3px}
  `;

  // ==================================================================
  // 5.5 标记按钮层：给每条帖子/评论挂一个 ✦ 按钮
  // ------------------------------------------------------------------
  // 这是「在评论区分析单条评论」的入口。
  // 站点（X）会整块重渲染，所以要定期自愈：重新算一遍可分析单元，
  // 给没按钮的单元补上按钮、给已消失的单元收走按钮。
  // ==================================================================
  const Marks = {
    HOST_CLASS: 'apa-host',
    MARK_CLASS: 'apa-mark',
    timer: null,

    /** 状态 → 图标 */
    GLYPH: {
      none: '✦',
      queued: '◔',
      running: '⟳',
      done: '✓',
      failed: '!'
    },

    /** 状态 → 提示文字 */
    LABEL: {
      none: '未分析 · 点一下分析',
      queued: '准备中…',
      running: '正在分析…',
      done: '已分析 · 点一下看结果',
      failed: '分析失败 · 点一下重试'
    },

    /** 把某个单元的按钮刷新成指定状态 */
    setState(unitId, state, entryId) {
      const btns = document.querySelectorAll('.' + Marks.MARK_CLASS + '[data-apa-for="' + CSS.escape(unitId) + '"]');
      btns.forEach(btn => {
        const st = state || 'none';
        btn.setAttribute('data-state', st);
        const glyph = btn.querySelector('.apa-glyph') || btn;
        glyph.textContent = Marks.GLYPH[st] || Marks.GLYPH.none;
        const label = Marks.LABEL[st] || Marks.LABEL.none;
        btn.setAttribute('title', label);
        btn.setAttribute('aria-label', label);
      });
    },

    /** 按已保存的状态刷新所有按钮（页面重渲染后自愈用） */
    refreshStates(units) {
      units.forEach(unit => {
        const hit = Status.get(unit.id);
        Marks.setState(unit.id, hit ? hit.state : 'none', hit ? hit.entryId : '');
      });
    },

    /** 给一组单元挂按钮 */
    attach(units) {
      units.forEach(unit => {
        const el = unit.el;
        if (!el || !el.parentElement) {
          return;
        }
        // 已经挂过就跳过
        if (el.getAttribute('data-apa-marked') === '1') {
          return;
        }
        // 主帖：挂到 <article> 内部，用 absolute 定位跟 X 原生图标同一行。
        // 评论：挂到评论容器（article 不适用）。
        const isPost = !!el.closest('article') && el.tagName === 'ARTICLE';
        const host = isPost ? el : el.parentElement;
        host.classList.add(Marks.HOST_CLASS);
        if (isPost) {
          host.classList.add('apa-host-post');
        }
        // 主帖按钮挂在 article 内（跟原生收藏/下载同一行）；
        // 评论按钮挂在评论容器右上角。
        // 状态决定图标与提示：未分析 ✦ / 排队中 ◔ / 分析中 ⟳ / 已分析 ✓ / 失败 !
        const st = Status.get(unit.id);
        const state = st ? st.state : 'none';
        const isCard = !!(unit.data && unit.data.isCard);
        const baseTitle = isCard ? '这条笔记（卡片摘要）'
          : (unit.isRoot ? '这条帖子' : '这条评论（带上下文）');
        const btn = DOM.create('button', {
          className: Marks.MARK_CLASS,
          attrs: {
            type: 'button',
            'data-apa-for': unit.id,
            'data-state': state
          }
        });
        const glyph = DOM.create('span', { className: 'apa-glyph', text: Marks.GLYPH[state] || Marks.GLYPH.none });
        btn.appendChild(glyph);
        const label = (Marks.LABEL[state] || Marks.LABEL.none) + ' · ' + baseTitle;
        btn.setAttribute('title', label);
        btn.setAttribute('aria-label', label);
        DOM.on(btn, 'click', e => {
          e.preventDefault();
          e.stopPropagation();
          Marks.onClick(unit, btn);
        });
        host.appendChild(btn);
        el.setAttribute('data-apa-marked', '1');
      });
    },

    /** 收走已经不存在的单元上的按钮 */
    detachStale(units) {
      const alive = new Set(units.map(u => u.id));
      document.querySelectorAll('.' + Marks.MARK_CLASS).forEach(btn => {
        const id = btn.getAttribute('data-apa-for');
        if (!alive.has(id)) {
          btn.remove();
          const host = btn.parentElement;
          if (host) {
            host.classList.remove(Marks.HOST_CLASS);
          }
        }
      });
      // 清掉标记过期的 article
      document.querySelectorAll('[data-apa-marked]').forEach(el => {
        if (!el.querySelector('.' + Marks.MARK_CLASS)
            && !Array.from(el.parentElement ? el.parentElement.children : []).some(c => c.classList.contains(Marks.MARK_CLASS))) {
          el.removeAttribute('data-apa-marked');
        }
      });
    },

    /**
     * 点按钮：以该单元为焦点。
     * 默认就是「分析它」—— 抓完快照就撒手，用户接着逛，分析在后台自己跑。
     * 「后台」只是实现细节，用户界面里不该出现这个词。
     * 需要立刻看结果时，用面板里的「立即分析」。
     */
    onClick(unit, btn) {
      const st = Status.get(unit.id);
      const state = st ? st.state : 'none';

      // 已经有记录（排队中 / 分析中 / 已完成 / 失败）→ 打开面板实时看
      //   排队中、分析中：订阅后台的实时输出，思考链和正文边跑边出
      //   已完成：显示存好的结果
      //   失败：显示原因并给重试
      if (st && st.entryId && state !== 'none') {
        Marks.markActive(unit, btn);
        UI.open();
        UI.watchAnalysis(st.entryId);
        return;
      }

      // 还没分析过 → 抓快照，开始分析
      Marks.markActive(unit, btn);
      UI.open();
      // 把 unit.id 一起传下去 —— 按钮的状态要靠它回写，
      // 而 unit.el 是文章本身，从它身上反查不到按钮（按钮是它的子节点）。
      UI.analyzeThis(unit.el, unit.id);
    },

    /** 高亮当前被选中的单元 */
    markActive(unit, btn) {
      document.querySelectorAll('.' + Marks.MARK_CLASS + '.on').forEach(b => b.classList.remove('on'));
      if (btn) {
        btn.classList.add('on');
      }
    },

    /** 自愈循环 */
    sweep() {
      try {
        const adapter = Adapter.get();
        if (typeof adapter.refreshUnits !== 'function') {
          return;
        }
        const cache = adapter.refreshUnits();
        // 状态自愈：页面重渲染后新挂的按钮要按已保存的状态显示图标
        try {
          Marks.refreshStates(cache.units || []);
        } catch (e) { /* 忽略 */ }
        // 心跳：把 sweep 的运行情况写进 DOM，方便从外部确认脚本到底跑没跑
        try {
          let hb = document.getElementById('apa-heartbeat');
          if (!hb) {
            hb = DOM.create('div', { id: 'apa-heartbeat' });
            hb.style.display = 'none';
            DOM.mount(hb);
          }
          hb.textContent = JSON.stringify({
            at: Date.now(),
            platform: PLATFORM,
            units: (cache.units || []).length,
            marks: document.querySelectorAll('.' + Marks.MARK_CLASS).length
          });
        } catch (e) { /* 忽略 */ }
        Marks.attach(cache.units);
        Marks.detachStale(cache.units);
      } catch (error) {
        Logger.warn('按钮自愈失败:', error);
      }
    },

    start() {
      if (Marks.timer) {
        return;
      }
      Marks.sweep();
      Marks.timer = setInterval(Marks.sweep, CONFIG.SWEEP_INTERVAL);
    },

    stop() {
      if (Marks.timer) {
        clearInterval(Marks.timer);
        Marks.timer = null;
      }
    }
  };

  const UI = {
    root: null,
    float: null,
    busy: false,
    lastAnalysis: '',
    lastReasoning: '',
    lastData: null,
    tab: 'result',

    toast(msg) {
      let el = document.querySelector('.apa-toast');
      if (!el) {
        el = DOM.create('div', { className: 'apa-toast' });
        DOM.mount(el);
      }
      el.textContent = msg;
      el.classList.add('show');
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
    },

    build(force) {
      if (this.root && !force) {
        return this.root;
      }
      if (force) {
        // 强制重建：旧的 DOM 已被 boot 清掉，这里只要丢掉引用
        this.root = null;
        this.float = null;
        this.lastAnalysis = '';
        this.lastReasoning = '';
        this.lastData = null;
      }
      DOM.ensureStyle(UI_STYLE_ID, UI_CSS);

      // 浮动球
      const float = DOM.create('div', { id: FLOAT_ID });
      float.innerHTML = [
        '<button type="button" class="apa-btn apa-main" data-act="quick" title="分析当前这条帖子">✦</button>',
        '<button type="button" class="apa-btn" data-act="open" title="打开面板 · 目录与结果">☰</button>'
      ].join('');
      DOM.mount(float);
      DOM.on(float.querySelector('[data-act="open"]'), 'click', () => this.open());
      DOM.on(float.querySelector('[data-act="quick"]'), 'click', () => {
        // 点 ✦ 就分析当前这条 —— 用户不需要想「丢后台」还是「立即分析」
        Marks.markActive(null, null);
        this.open();
        // 没点具体某条 → 用当前页主帖的标识
        const rootBtn = document.querySelector('.' + Marks.MARK_CLASS + '[data-apa-for]');
        const uid = rootBtn ? rootBtn.getAttribute('data-apa-for') : '';
        this.analyzeThis(null, uid);
      });
      this.float = float;

      // 面板
      const root = DOM.create('div', { id: PANEL_ID });
      root.innerHTML = [
        '<div class="apa-mask"></div>',
        '<div class="apa-panel">',
        '  <div class="apa-head">',
        '    <div class="apa-title">✦ AI 帖子分析师</div>',
        '    <div class="apa-sub" data-el="sub">等待抓取</div>',
        '    <div class="apa-head-actions">',
        '      <button type="button" data-act="vault">知识库</button>',
        '      <button type="button" data-act="verify" disabled>对抗式复核</button>',
        '      <button type="button" data-act="copy">复制</button>',
        '      <button type="button" data-act="export">导出</button>',
        '      <button type="button" data-act="settings">设置</button>',
        '      <button type="button" data-act="close">✕</button>',
        '    </div>',
        '  </div>',
        '  <div class="apa-body">',
        '    <div class="apa-left">',
        '      <div class="apa-left-head"><span>目录</span>'
          + '<button type="button" data-act="refresh" title="重新抓取">↻</button></div>',
        '      <div class="apa-left-body apa-scroll" data-el="preview"></div>',
        '    </div>',
        '    <div class="apa-right">',
        '      <div class="apa-tabs">',
        '        <span class="apa-tab active" data-tab="result">分析结果</span>',
        '        <span class="apa-tab" data-tab="source">送入模型的内容</span>',
        '        <span class="apa-tab" data-tab="history">历史</span>',
        '        <span class="apa-tab" data-tab="vault">知识库</span>',
        '        <span class="apa-status" data-el="status"></span>',
        '      </div>',
        '      <div class="apa-preview" data-el="previewBox"></div>',
        '      <div class="apa-out apa-scroll" data-el="out">',
        '        <div class="apa-empty">点页面上任意一条帖子或评论旁边的 ✦，它就开始分析。<br>'
          + '你接着逛就行 —— 结果出来会右上角提醒你，想看的时候随时点开。</div>',
        '      </div>',
        '    </div>',
        '  </div>',
        '  <div class="apa-settings" data-el="settings"></div>',
        '</div>'
      ].join('');
      DOM.mount(root);
      this.root = root;
      this.bind();
      this.buildSettings();
      return root;
    },

    el(name) {
      return this.root ? this.root.querySelector('[data-el="' + name + '"]') : null;
    },

    bind() {
      const root = this.root;
      DOM.on(root.querySelector('.apa-mask'), 'click', () => this.close());
      DOM.on(root.querySelector('[data-act="close"]'), 'click', () => this.close());
      // 目录：点某一条 → 打开它，并置为已读
      DOM.on(root.querySelector('[data-el="preview"]'), 'click', e => {
        const item = DOM.closest(e.target, '[data-toc-entry]');
        if (!item) {
          return;
        }
        e.stopPropagation();
        this.openFromToc(item.getAttribute('data-toc-entry'));
      });

      DOM.on(root.querySelector('[data-act="vault"]'), 'click', () => this.openPanel('vault'));
      DOM.on(root.querySelector('[data-act="verify"]'), 'click', () => this.verify());
      DOM.on(root.querySelector('[data-act="copy"]'), 'click', () => {
        if (!this.lastAnalysis) {
          this.toast('还没有分析结果');
          return;
        }
        navigator.clipboard.writeText(this.lastAnalysis).then(
          () => this.toast('已复制到剪贴板'),
          () => this.toast('复制失败，请手动选择')
        );
      });
      DOM.on(root.querySelector('[data-act="export"]'), 'click', () => this.exportResult());
      DOM.on(root.querySelector('[data-act="refresh"]'), 'click', async () => {
        // 只重新抓一次预览（不改抓取内容），不触发分析 ——
        // 分析只有一条路径：点 ✦ → 开始分析 → 实时看
        const focused = document.querySelector('.' + Marks.MARK_CLASS + '.on');
        const adapter = Adapter.get();
        let el = null;
        if (focused && typeof adapter.unitOf === 'function') {
          const unit = adapter.unitOf(focused);
          el = unit ? unit.el : null;
        }
        try {
          const data = await Capture.run(el);
          this.lastData = data;
          this.renderPreview(data);
          this.setStatus('已重新抓取');
        } catch (error) {
          Logger.error(error);
          this.setStatus('抓取失败：' + error.message, 'err');
        }
      });
      DOM.on(root.querySelector('[data-act="settings"]'), 'click', () => this.openSettings());

      DOM.on(root, 'keydown', e => {
        if (e.key === 'Escape' && this.root.style.display !== 'none') {
          e.stopPropagation();
          this.close();
        }
      }, true);

      // 面板内滚动不穿透
      DOM.on(root, 'wheel', e => e.stopPropagation(), { passive: true });

      DOM.on(root.querySelector('.apa-tabs'), 'click', e => {
        const tab = DOM.closest(e.target, '[data-tab]');
        if (!tab) {
          return;
        }
        this.switchTab(tab.getAttribute('data-tab'));
      });
    },

    switchTab(tab) {
      this.tab = tab;
      const root = this.root;
      root.querySelectorAll('.apa-tab').forEach(t => {
        t.classList.toggle('active', t.getAttribute('data-tab') === tab);
      });
      if (tab === 'source') {
        this.renderSource();
      } else if (tab === 'history') {
        this.renderHistory();
      } else if (tab === 'vault') {
        this.renderVault();
      } else {
        this.renderResult();
      }
    },

    open() {
      this.build();
      this.root.style.display = 'flex';
      this.renderToc();
    },

    close() {
      if (this.root) {
        this.root.style.display = 'none';
        // 取消实时订阅 —— 面板关了就不该再往里写。
        // 分析本身在后台继续跑完，结果照样会存进知识库。
        if (typeof this._unwatch === 'function') {
          try { this._unwatch(); } catch (e) { /* 忽略 */ }
          this._unwatch = null;
        }
      }
    },

    setStatus(text, kind) {
      const el = this.el('status');
      if (!el) {
        return;
      }
      el.textContent = text || '';
      el.className = 'apa-status' + (kind ? ' ' + kind : '');
    },

    setSub(text) {
      const el = this.el('sub');
      if (el) {
        el.textContent = text;
      }
    },

    // ---- 抓取预览 ----
    /**
     * 左栏目录树。
     *
     * 结构：一天 → 当天分析过哪些帖子 → 每条标已读/未读。
     *
     *   ▾ 2026-12-06            3 未读
     *      ● 某某说的那句话…        帖子
     *      ○ 另一条…              评论
     *
     * 「已读/未读」是独立于分析状态的另一件事：
     *   分析完 ≠ 看过。后台跑的时候人可能在刷别的，
     *   所以只有用户真的点开看过，才置为已读。
     */
    renderToc() {
      const box = this.el('preview');
      if (!box) {
        return;
      }
      const days = Vault.days();
      if (!days.length) {
        box.innerHTML = '<div class="apa-toc-empty">还没有分析过任何内容。<br><br>'
          + '逛到哪条想分析，就点那条旁边的 ✦。'
          + '这里会按天列出你读过的每一条。</div>';
        return;
      }

      const lines = [];
      days.forEach((day, di) => {
        const list = Vault.day(day);
        const unread = list.filter(e => e.status === 'done' && !e.read).length;
        const total = list.length;
        lines.push('<details class="apa-toc-day"' + (di === 0 ? ' open' : '') + '>');
        lines.push('<summary>');
        lines.push('<span class="apa-toc-date">' + Text.escape(day) + '</span>');
        lines.push('<span class="apa-toc-count">');
        if (unread > 0) {
          lines.push('<span class="apa-toc-unread">' + unread + '</span>');
        }
        lines.push('<span>' + total + ' 条</span>');
        lines.push('</span>');
        lines.push('</summary>');
        lines.push('<div class="apa-toc-items">');

        if (!list.length) {
          lines.push('<div class="apa-toc-empty">这天没有条目</div>');
        }
        list.forEach(e => {
          const isRead = !!e.read;
          const stateLabel = { queued: '准备中', running: '分析中', done: '', failed: '失败' }[e.status] || '';
          lines.push('<div class="apa-toc-item' + (isRead ? ' read' : '')
            + (this.currentEntryId === e.id ? ' on' : '') + '" data-toc-entry="' + e.id + '">');
          lines.push('<span class="apa-dot"></span>');
          lines.push('<div class="apa-toc-text">' + Text.escape(e.title || '(无标题)') + '</div>');
          lines.push('</div>');
          lines.push('<div class="apa-toc-meta" style="margin:-4px 0 2px 20px">');
          lines.push('<span>@' + Text.escape(e.author || '未知') + '</span>');
          lines.push('<span>' + (e.kind === 'comment' ? '评论' : '帖子') + '</span>');
          if (stateLabel) {
            lines.push('<span class="apa-toc-badge state-' + e.status + '">' + stateLabel + '</span>');
          }
          lines.push('</div>');
        });
        lines.push('</div>');
        lines.push('</details>');
      });
      box.innerHTML = lines.join('');
    },

    renderPreview(data) {
      // 抓取预览现在渲染到「送入模型的内容」标签的上方 ——
      // 左栏改成了目录树。预览里的图片缩略图、链接域名是 prompt 里没有的，
      // 所以仍然要留着给人看。
      const box = this.el('previewBox');
      if (!box) {
        return;
      }
      box.style.display = 'block';
      if (!data) {
        box.innerHTML = '<div class="apa-empty">还没抓取</div>';
        return;
      }
      const post = data.post || {};
      const lines = [];
      lines.push('<div class="apa-meta">');
      lines.push('<div><span class="k">平台</span> <b>' + Text.escape(data.platform) + '</b></div>');
      lines.push('<div><span class="k">账号</span> ' + Text.escape(data.account) + '</div>');
      lines.push('<div><span class="k">状态</span> ' + Text.escape(data.browserState) + '</div>');
      lines.push('<div><span class="k">正文</span> ' + Text.count(post.text) + ' 字</div>');
      lines.push('<div><span class="k">评论</span> ' + (data.comments || []).length + ' 条</div>');
      lines.push('</div>');

      // 焦点：分析的是整条帖子，还是某一条评论
      const ctx = data.context;
      if (ctx && ctx.focus) {
        const isComment = !ctx.focus.isRoot;
        lines.push('<div style="margin-bottom:12px;border:1px solid ' + (isComment ? 'rgba(124,92,255,.5)' : 'rgba(245,197,24,.45)')
          + ';border-radius:9px;padding:9px 11px">');
        lines.push('<div style="font-size:11.5px;color:#9aa4ad;margin-bottom:5px">'
          + (isComment ? '本次分析对象：一条评论' : '本次分析对象：主帖') + '</div>');
        if (isComment) {
          lines.push('<div style="font-size:12.5px;line-height:1.6">' + Text.escape(Text.cut(ctx.focus.text || '', 200)) + '</div>');
          lines.push('<div style="font-size:11.5px;color:#71767b;margin-top:5px">by @'
            + Text.escape(ctx.focus.author || '匿名')
            + ' · 第 ' + (ctx.focus.depth || 0) + ' 层'
            + (ctx.ancestors && ctx.ancestors.length ? ' · 带 ' + ctx.ancestors.length + ' 层上文' : '')
            + (ctx.siblings && ctx.siblings.length ? ' · 同层 ' + ctx.siblings.length + ' 条' : '')
            + '</div>');
        } else {
          lines.push('<div style="font-size:12.5px;line-height:1.6">' + Text.escape(Text.cut(post.text || '（无正文）', 200)) + '</div>');
          lines.push('<div style="font-size:11.5px;color:#71767b;margin-top:5px">by @'
            + Text.escape(post.author || post.handle || '未知') + '</div>');
        }
        lines.push('</div>');
      }

      if (post.title) {
        lines.push('<div style="font-weight:600;margin-bottom:6px">' + Text.escape(post.title) + '</div>');
      }
      if (post.author) {
        lines.push('<div style="color:#71767b;font-size:12px;margin-bottom:8px">' + Text.escape(post.author)
          + (post.handle ? ' @' + Text.escape(post.handle) : '') + '</div>');
      }
      lines.push('<div class="apa-source">' + Text.escape(Text.clip(post.text || '（无正文）', 900)) + '</div>');

      // 图片：把缩略图摆出来，并标出哪几张已经取到内容
      const media = post.media || [];
      const gotImages = this.lastImages || [];
      if (media.length) {
        lines.push('<div style="margin-top:14px;font-size:12px;color:#f5c518">图片（' + media.length + ' 张'
          + (gotImages.length ? '，已取到 ' + gotImages.length + ' 张送去模型' : '，未取到内容') + '）</div>');
        lines.push('<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:7px">');
        media.slice(0, CONFIG.MAX_IMAGES).forEach(function (m) {
          if (m.type === 'video') {
            lines.push('<div style="width:76px;height:76px;border-radius:7px;background:#22262b;display:flex;'
              + 'align-items:center;justify-content:center;font-size:11px;color:#9aa4ad">视频</div>');
            return;
          }
          lines.push('<img src="' + Text.escape(m.url || '') + '" alt="'
            + Text.escape(m.alt || '') + '" style="width:76px;height:76px;object-fit:cover;border-radius:7px;'
            + 'border:1px solid #2f3336">');
        });
        lines.push('</div>');
      }

      // 外部链接
      const links = post.links || [];
      if (links.length) {
        lines.push('<div style="margin-top:14px;font-size:12px;color:#f5c518">引用链接（' + links.length + ' 个）</div>');
        links.slice(0, 8).forEach(function (l) {
          lines.push('<div style="font-size:11.5px;color:#b7c0c8;margin-top:5px;word-break:break-all">'
            + (l.domain ? '<span style="color:#7c5cff">' + Text.escape(l.domain) + '</span> · ' : '')
            + Text.escape(l.shown || l.url) + '</div>');
        });
      }
      if ((data.comments || []).length) {
        lines.push('<div style="margin-top:14px;font-size:12px;color:#f5c518">评论区（前 5 条）</div>');
        data.comments.slice(0, 5).forEach(c => {
          lines.push('<div class="apa-history-item" style="cursor:default;margin-top:6px">'
            + '<div>' + Text.escape(Text.cut(c.text, 120)) + '</div>'
            + '<div class="t">' + Text.escape(c.author || '匿名') + (c.likes ? ' · 赞 ' + Text.escape(c.likes) : '') + '</div>'
            + '</div>');
        });
      }
      box.innerHTML = lines.join('');
    },

    /**
     * 知识库面板：按天分组、队列状态、每日汇总。
     * 这一页就是「知识生产线」的操作台。
     */
    renderVault() {
      const box = this.el('out');
      if (!box) {
        return;
      }
      const days = Vault.days();
      const stats = Vault.queueStats();
      const total = Vault.totalCount();
      const lines = [];

      lines.push('<div class="apa-vault-head">');
      lines.push('<div class="apa-vault-stats">');
      lines.push('<div><b>' + total + '</b><span>已沉淀</span></div>');
      lines.push('<div><b>' + stats.queued + '</b><span>准备中</span></div>');
      lines.push('<div><b>' + stats.running + '</b><span>分析中</span></div>');
      lines.push('<div><b>' + stats.failed + '</b><span>失败</span></div>');
      lines.push('<div><b>' + days.length + '</b><span>天数</span></div>');
      lines.push('</div>');
      lines.push('<div class="apa-vault-actions">');
      lines.push('<button type="button" data-act="digest">汇总今日</button>');
      lines.push('<button type="button" data-act="selfcheck">自检</button>');
      lines.push('<button type="button" data-act="export-day">导出今日 Markdown</button>');
      lines.push('<button type="button" data-act="export-all">导出全部</button>');
      lines.push('</div>');
      lines.push('</div>');

      if (!days.length) {
        lines.push('<div class="apa-empty">知识库还是空的。<br>'
          + '逛到有意思的帖子，点它旁边的 ✦ 就会开始分析 —— 你接着逛，'
          + '结果出来会提醒你，这里按天列出你读过的每一条。</div>');
        box.innerHTML = lines.join('');
        this.bindVaultActions();
        return;
      }

      days.forEach(day => {
        const list = Vault.day(day);
        const digest = Digest.get(day);
        const doneCount = list.filter(e => e.status === 'done').length;
        lines.push('<details class="apa-vault-day"' + (day === days[0] ? ' open' : '') + '>');
        lines.push('<summary>' + day + ' · ' + list.length + ' 条（已完成 ' + doneCount + '）'
          + (digest ? ' · 已汇总' : '') + '</summary>');

        // 当天汇总（清单 + 需留意说法 + 矛盾 + 缺口）
        if (digest) {
          lines.push('<div class="apa-vault-digest">');
          lines.push('<div class="apa-vault-sub">清单</div>');
          lines.push('<div class="apa-source">' + Text.escape(digest.checklist || '') + '</div>');
          lines.push('<div class="apa-vault-sub">需要留意的说法</div>');
          lines.push('<div class="apa-source">' + Text.escape(digest.claims || '') + '</div>');
          lines.push('<div class="apa-vault-sub">互相矛盾的地方</div>');
          lines.push('<div class="apa-source">' + Text.escape(digest.conflicts || '') + '</div>');
          lines.push('<div class="apa-vault-sub">我的知识缺口</div>');
          lines.push('<div class="apa-source">' + Text.escape(digest.gaps || '') + '</div>');
          lines.push('<div style="display:flex;gap:6px;margin-top:8px">');
          lines.push('<button type="button" data-act="copy-digest" data-day="' + day + '">复制汇总</button>');
          lines.push('<button type="button" data-act="show-raw" data-day="' + day + '">看原文</button>');
          lines.push('<button type="button" data-act="rebuild-digest" data-day="' + day + '">重新汇总</button>');
          lines.push('</div>');
          lines.push('</div>');
        } else {
          lines.push('<div class="apa-vault-digest"><button type="button" data-act="digest" data-day="' + day + '">'
            + '汇总这一天</button></div>');
        }

        // 条目列表
        lines.push('<div class="apa-vault-items">');
        list.forEach(e => {
          const badge = { queued: '准备中', running: '分析中', done: '已完成', failed: '失败' }[e.status] || e.status;
          lines.push('<div class="apa-vault-item" data-entry="' + e.id + '">');
          lines.push('<div class="apa-vault-item-head">');
          lines.push('<span class="apa-badge apa-badge-' + e.status + '">' + badge + '</span>');
          lines.push('<span class="apa-vault-kind">' + (e.kind === 'comment' ? '评论' : '帖子') + '</span>');
          lines.push('<span class="apa-vault-author">@' + Text.escape(e.author || '未知') + '</span>');
          lines.push('<span class="apa-vault-time">' + DateUtil.format(e.createdAt) + '</span>');
          lines.push('</div>');
          lines.push('<div class="apa-vault-item-title">' + Text.escape(e.title || '') + '</div>');
          if (e.status === 'failed' && e.error) {
            lines.push('<div class="apa-vault-err">' + Text.escape(e.error) + '</div>');
            lines.push('<button type="button" data-act="retry" data-entry="' + e.id + '">重试</button>');
          }
          if (e.analysis) {
            lines.push('<div class="apa-vault-item-analysis">' + Markdown.render(e.analysis) + '</div>');
          }
          lines.push('</div>');
        });
        lines.push('</div>');
        lines.push('</details>');
      });

      box.innerHTML = lines.join('');
      this.bindVaultActions();
    },

    /** 知识库面板上的按钮 */
    bindVaultActions() {
      const box = this.el('out');
      if (!box) {
        return;
      }
      DOM.on(box, 'click', e => {
        const btn = DOM.closest(e.target, '[data-act]');
        if (!btn) {
          return;
        }
        const act = btn.getAttribute('data-act');
        const day = btn.getAttribute('data-day') || Vault.todayKey();
        const entryId = btn.getAttribute('data-entry');

        if (act === 'selfcheck') {
          this.selfCheck(day);
        } else if (act === 'digest') {
          this.buildDigest(day);
        } else if (act === 'rebuild-digest') {
          this.buildDigest(day);
        } else if (act === 'export-day') {
          Exporter.exportDay(day);
          this.toast('已导出 ' + day);
        } else if (act === 'export-all') {
          Exporter.exportAll();
          this.toast('已导出全部');
        } else if (act === 'show-raw') {
          const digest = Digest.get(day);
          if (digest) {
            const box = this.el('out');
            const raw = box.querySelector('.apa-vault-raw');
            if (raw) {
              raw.style.display = raw.style.display === 'block' ? 'none' : 'block';
            } else {
              const div = DOM.create('div', { className: 'apa-vault-raw apa-source' });
              div.textContent = digest.text || '(空)';
              div.style.cssText = 'margin-top:8px;white-space:pre-wrap;font-size:12px;line-height:1.6';
              const holder = box.querySelector('.apa-vault-digest');
              if (holder) {
                holder.appendChild(div);
              }
            }
          }
        } else if (act === 'copy-digest') {
          const digest = Digest.get(day);
          if (digest && digest.text) {
            navigator.clipboard.writeText(digest.text).then(
              () => this.toast('汇总已复制'),
              () => this.toast('复制失败')
            );
          }
        } else if (act === 'retry') {
          Worker.retry(entryId);
          this.toast('已重新排队');
          setTimeout(() => this.renderVault(), 600);
        }
      });
    },

    /**
     * 自检：把 Vault 的真实状态摊开显示。
     * 用来定位「界面有、汇总说没有」这类存储层的问题。
     */
    selfCheck(day) {
      const d = day || Vault.todayKey();
      const raw = Store.get(Vault.DAY_KEY + d, 'NOT_FOUND');
      const list = Vault.day(d);
      const q = Vault.queue();
      const lines = [];
      lines.push('<div class="apa-vault-digest">');
      lines.push('<div class="apa-vault-sub">自检 · ' + d + '</div>');
      lines.push('<div class="apa-source">');
      lines.push('Store 里这天的键：' + Vault.DAY_KEY + d + '\n');
      lines.push('取到的类型：' + (Array.isArray(raw) ? '数组[' + raw.length + ']' : typeof raw) + '\n');
      lines.push('Vault.day 返回：' + list.length + ' 条\n');
      lines.push('其中 done：' + list.filter(e => e.status === 'done').length
        + '，done 且有 analysis：' + list.filter(e => e.status === 'done' && e.analysis).length + '\n');
      lines.push('队列：' + q.length + ' 条（' + q.map(e => e.status).join(', ') + '）\n');
      lines.push('今天键：' + Vault.todayKey() + '，days：' + Vault.days().join(', ') + '\n');
      lines.push('存储可用：GM=' + Store.available() + '\n');
      list.slice(0, 5).forEach(e => {
        lines.push('- ' + e.id + ' status=' + e.status + ' analysis=' + (e.analysis ? e.analysis.length : 0) + ' 字');
      });
      lines.push('</div>');
      lines.push('</div>');
      const box = this.el('out');
      if (box) {
        const days = Vault.days();
        const head = box.querySelector('.apa-vault-head');
        head.insertAdjacentHTML('afterend', lines.join(''));
      }
    },

    /**
     * 打开目录里的某一条：显示它的分析，并置为已读。
     * 「分析完」和「看过了」是两件事 —— 只有真的点开看过，才算已读。
     */
    openFromToc(entryId) {
      const hit = Vault.find(entryId);
      if (!hit) {
        return;
      }
      this.currentEntryId = entryId;
      // 置为已读
      if (!hit.read) {
        Vault.setRead(entryId, true);
      }
      this.build();
      this.root.style.display = 'flex';

      const out = this.el('out');
      const status = this.el('status');
      this.lastAnalysis = hit.analysis || '';
      this.lastReasoning = '';
      this.setSub(hit.title || '');

      if (hit.status === 'done' && hit.analysis) {
        this.switchTab('result');
        out.innerHTML = this.renderStream(hit.analysis, '');
        this.setStatus('已完成 · ' + DateUtil.format(hit.finishedAt || hit.createdAt), 'ok');
      } else if (hit.status === 'failed') {
        this.switchTab('result');
        out.innerHTML = '<div class="apa-empty">分析失败：' + Text.escape(hit.error || '未知原因')
          + '<br><br><button type="button" data-act="retry" data-entry="' + entryId + '">重试</button></div>';
        this.setStatus('分析失败：' + (hit.error || ''), 'err');
      } else {
        // 排队中 / 分析中 → 订阅实时输出
        this.switchTab('result');
        out.innerHTML = '<div class="apa-empty">' + (hit.status === 'running' ? '正在分析…' : '准备中…')
          + '下面会实时出现模型的思考与输出</div>';
        this.setStatus(hit.status === 'running' ? '正在分析…' : '准备中…');
        // 取消上一个订阅（不然会一直累积，且旧回调还会乱改面板）
        if (typeof this._unwatch === 'function') {
          try { this._unwatch(); } catch (e) { /* 忽略 */ }
          this._unwatch = null;
        }
        // 取消上一个订阅
      if (typeof this._unwatch === 'function') {
        try { this._unwatch(); } catch (e) { /* 忽略 */ }
        this._unwatch = null;
      }
      this._unwatch = Worker.listen(entryId, (type, payload) => {
          if (type === 'delta') {
            const now = Date.now();
            if (now - (this._lastRender || 0) > 80) {
              this._lastRender = now;
              out.innerHTML = this.renderStream(payload.full || '', payload.think || '');
              out.scrollTop = out.scrollHeight;
            }
          } else if (type === 'done') {
            this.setStatus('完成 · ' + DateUtil.format(Date.now()), 'ok');
          }
        });
      }
      this.renderToc();
    },

    /** 生成某天的汇总 */
    async buildDigest(day) {
      if (this.digestBusy) {
        return;
      }
      this.digestBusy = true;
      const out = this.el('out');
      const prev = out ? out.innerHTML : '';
      if (out) {
        out.innerHTML = '<div class="apa-empty">正在汇总 ' + day + ' 的 ' + Vault.countOf(day) + ' 条内容…<br>'
          + '<span style="font-size:12px">条目多时可能要等一会儿</span></div>';
      }
      try {
        const digest = await Digest.build(day);
        this.toast('汇总完成');
      } catch (error) {
        Logger.error(error);
        this.toast('汇总失败：' + error.message);
        if (out) {
          out.innerHTML = prev;
        }
      } finally {
        this.digestBusy = false;
        this.switchTab('vault');
      }
    },

    /** 打开面板并切到某个标签 */
    openPanel(tab) {
      this.build();
      this.root.style.display = 'flex';
      this.renderToc();
      if (tab) {
        this.switchTab(tab);
      }
    },

    /**
     * 点一下就开始分析：抓快照 → 立刻返回，不打扰当前浏览。
     */
    /**
     * 点一下就开始分析。
     *
     * **不互斥** —— 用户逛着帖可能一口气点三四条，
     * 每次点击都要能立刻响应，而不是被上一次拦下。
     * 抓取很快，并发提交没有风险。
     */
    async analyzeThis(focusEl, unitId) {
      this.setStatus('正在抓取快照…');
      try {
        const data = await Capture.run(focusEl, unitId);
        const entry = await Worker.submit(data, { unitId: data.unitId });
        this.toast('开始分析了，你接着逛');
        this.setStatus('正在分析：' + Text.cut(entry.title || '', 30), 'ok');
        // 立刻切过去看实时输出 ——
        // 用户点了 ✦ 就该马上看到东西在跑，而不是一个空面板。
        this.watchAnalysis(entry.id);
      } catch (error) {
        Logger.error(error);
        this.toast('分析失败：' + error.message);
        this.setStatus('分析失败：' + error.message, 'err');
      }
    },

    /**
     * 实时看某一条分析。
     *
     * 不管那条现在是什么状态（准备中 / 分析中 / 已完成 / 失败），
     * 点了 ✦ 就来这里：打开面板、切到「分析结果」、
     * 订阅 Worker 的实时输出 —— 思考链和正文边跑边出。
     *
     * 已经跑完的，直接显示存好的结果（不需要订阅）。
     */
    watchAnalysis(entryId) {
      const hit = Vault.find(entryId);
      if (!hit) {
        this.toast('找不到那条记录');
        return;
      }
      this.build();
      this.root.style.display = 'flex';
      this.switchTab('result');

      const out = this.el('out');
      const status = this.el('status');
      this.setSub(hit.title || '');
      this.lastAnalysis = hit.analysis || '';
      this.lastReasoning = '';

      // 已完成：直接显示结果
      if (hit.status === 'done' && hit.analysis) {
        out.innerHTML = this.renderStream(hit.analysis, '');
        this.setStatus('已完成 · ' + DateUtil.format(hit.finishedAt || hit.createdAt), 'ok');
        return;
      }
      // 失败：显示原因，并给重试
      if (hit.status === 'failed') {
        out.innerHTML = '<div class="apa-empty">上次分析失败：' + Text.escape(hit.error || '未知原因')
          + '<br><br><button type="button" data-act="retry" data-entry="' + entryId + '">重试</button></div>';
        this.setStatus('上次分析失败：' + (hit.error || ''), 'err');
        return;
      }

      // 排队中 / 分析中：订阅实时输出
      out.innerHTML = '<div class="apa-empty">' +
        (hit.status === 'running' ? '正在分析…下面会实时出现模型的思考与输出' : '准备中…下面会实时出现模型的思考与输出') +
        '</div>';
      this.setStatus(hit.status === 'running' ? '正在分析…' : '排队中…');

      this._unwatch = Worker.listen(entryId, (type, payload) => {
        if (type === 'start') {
          this.setStatus('正在准备…');
        } else if (type === 'delta') {
          const now = Date.now();
          if (now - (this._lastRender || 0) > 80) {
            this._lastRender = now;
            out.innerHTML = this.renderStream(payload.full || '', payload.think || '');
            out.scrollTop = out.scrollHeight;
          }
        } else if (type === 'done') {
          this.setStatus('完成 · ' + DateUtil.format(Date.now()), 'ok');
          this.lastAnalysis = payload.full || '';
        } else if (type === 'error') {
          const why = Gateway.explain(payload.error);
          this.setStatus('失败：' + why, 'err');
          out.innerHTML = '<div class="apa-empty">调用失败：' + Text.escape(why) + '</div>';
        }
      });
    },

    /**
     * 把知识库里某一条分析结果调出来看。
     * 点「已分析」的按钮时用 —— 不重新分析，直接看之前那份。
     */
    showEntry(entryId) {
      const hit = Vault.find(entryId);
      if (!hit) {
        this.toast('找不到那条记录');
        return;
      }
      this.build();
      this.root.style.display = 'flex';
      this.switchTab('vault');
      // 展开那一天，并高亮那条
      setTimeout(() => {
        const item = this.root.querySelector('.apa-vault-item[data-entry="' + entryId + '"]');
        if (!item) {
          return;
        }
        // 它所在的那一天必须展开，否则点在折叠块里看不见
        const day = item.closest('.apa-vault-day');
        if (day) {
          day.open = true;
        }
        item.style.outline = '2px solid var(--brand)';
        item.style.borderRadius = '8px';
        item.scrollIntoView({ block: 'center' });
        setTimeout(() => {
          item.style.outline = '';
        }, 4000);
      }, 150);
      this.toast('已分析 · ' + Text.cut(hit.title || '', 24));
    },

    /**
     * 调整帖子右上角那一排图标（收藏 / 下载 / ✦）的垂直位置。
     *
     * X 原生把它们放在 top:6px。整体加一个偏移，
     * 三个图标永远同一行 —— 偏移量写在一条专属规则里，JS 改数字就行。
     */
    applyRowTop(shift) {
      const v = Number(shift) || 0;
      // BASE = -3：X 昵称文字的中心在 y=10，按钮高 26，所以 top = 10 - 13 = -3
      // 这样「收藏 / 下载 / ✦」这一排就跟昵称同一水平线。
      let style = document.getElementById('apa-row-style');
      if (!style) {
        style = DOM.create('style', { id: 'apa-row-style' });
        DOM.mount(style);
      }
      const top = -3 + v;
      style.textContent =
        'article > button.xb-star,article > button.xmd-dl,'
        + 'article > div > button.xb-star,article > div > button.xmd-dl{top:' + top + 'px!important}\n'
        + '.apa-mark{top:' + top + 'px!important}';
    },

    renderResult() {
      const box = this.el('out');
      if (!box) {
        return;
      }
      if (!this.lastAnalysis) {
        box.innerHTML = '<div class="apa-empty">还没有分析结果</div>';
        return;
      }
      box.innerHTML = this.renderStream(this.lastAnalysis, this.lastReasoning, false);
    },

    renderSource() {
      const box = this.el('out');
      if (!box) {
        return;
      }
      if (!this.lastData) {
        box.innerHTML = '<div class="apa-empty">还没抓取</div>';
        return;
      }
      const msgs = PromptBuilder.build(this.lastData);
      const text = msgs.map(m => '[' + (m.role === 'system' ? '系统提示词' : '用户提示词') + ']\n' + m.content).join('\n\n' + '-'.repeat(40) + '\n\n');
      box.innerHTML = '<div class="apa-source">' + Text.escape(text) + '</div>';
    },

    renderHistory() {
      const box = this.el('out');
      if (!box) {
        return;
      }
      const raw = Store.get('history', []);
      const list = Array.isArray(raw) ? raw : [];
      if (!list.length) {
        box.innerHTML = '<div class="apa-empty">还没有历史分析</div>';
        return;
      }
      box.innerHTML = list.map((h, i) => {
        return '<div class="apa-history-item" data-h="' + i + '">'
          + '<div>' + Text.escape(Text.cut(h.title || h.url, 120)) + '</div>'
          + '<div class="t">' + Text.escape(h.time || '') + ' · ' + Text.escape(h.model || '') + '</div>'
          + '</div>';
      }).join('');
      DOM.on(box, 'click', e => {
        const item = DOM.closest(e.target, '[data-h]');
        if (!item) {
          return;
        }
        const h = list[Number(item.getAttribute('data-h'))];
        if (h) {
          this.lastAnalysis = h.analysis || '';
          this.switchTab('result');
          this.toast('已载入历史分析');
        }
      });
    },

    // ---- 设置 ----
    buildSettings() {
      const box = this.el('settings');
      if (!box) {
        return;
      }
      const s = Settings.load();
      box.innerHTML = [
        '<div class="apa-head"><div class="apa-title">设置</div>',
        '<div class="apa-head-actions"><button type="button" data-act="set-close">✕</button></div></div>',
        '<div class="apa-set-nav">',
        '  <span class="active" data-sec="gateway">网关与模型</span>',
        '  <span data-sec="prompt">提示词</span>',
        '  <span data-sec="ui">界面与通知</span>',
        '</div>',
        '<div class="apa-set-body">',
        '<div class="apa-set-sec on" data-sec-body="gateway">',
        '  <div class="apa-field"><label>网关地址</label>',
        '    <input type="text" data-set="gatewayBase" value="' + Text.escape(s.gatewayBase) + '">',
        '    <div class="hint">本机 magpie 网关，默认 http://127.0.0.1:3430</div></div>',
        '  <div class="apa-field"><label>网关密钥（可留空）</label>',
        '    <input type="text" data-set="gatewayKey" value="' + Text.escape(s.gatewayKey) + '" placeholder="sk-magpie-key-...">',
        '    <div class="hint">magpie → Gateway → Gateway keys 里创建；留空则不带 Authorization 头</div></div>',
        '  <div class="apa-field"><label>模型</label>',
        '    <input type="text" data-set="model" value="' + Text.escape(s.model) + '">',
        '    <div class="hint">路由组写法：group/vigorously-ai</div></div>',
        '  <div class="apa-field"><label>思考强度</label>',
        '    <select data-set="reasoningEffort">',
        '      <option value="">（不指定，由路由组决定）</option>',
        '      <option value="minimal">minimal · 最快</option>',
        '      <option value="low">low · 默认（想清楚但别磨蹭）</option>',
        '      <option value="medium">medium</option>',
        '      <option value="high">high · 深度核查（慢、耗 token）</option>',
        '      <option value="max">max</option>',
        '    </select>',
        '    <div class="hint">实测 high 会把大量 token 花在思考里、正文被截断；low 正文完整</div></div>',
        '  <div class="apa-field"><label>单次最大输出 token</label>',
        '    <input type="number" data-set="maxTokens" value="' + Text.escape(s.maxTokens) + '">',
        '</div>',
        '<div class="apa-set-sec" data-sec-body="ui">',
        '    <div class="hint">太小会导致「想了半天没正文」，建议不低于 16000</div></div>',
        '  <div class="apa-field"><label>图标行垂直偏移</label>',
        '    <input type="range" data-set="rowTop" min="-16" max="40" step="1">',
        '    <div class="hint">把帖子右上角那一排图标（收藏 / 下载 / ✦）整体上下挪。'
        + '0 = 与作者昵称同一水平线，往上为负、往下为正。三个图标永远同一行。'
        + '当前：<span class="apa-rowtop-val">' + (s.rowTop > 0 ? '+' : '') + (s.rowTop || 0) + ' px</span></div></div>',
        '  <div class="apa-field"><label>同时分析几条</label>',
        '    <input type="number" data-set="concurrency" min="1" max="8" value="' + Text.escape(s.concurrency) + '">',
        '    <div class="hint">逛着帖可能一口气点三四条，这里决定同时跑几个（1-8）。</div></div>',
        '  <div class="apa-field"><label>完成提醒</label>',
        '    <select data-set="notifyEnabled">',
        '      <option value="1">开启（角标提示，不弹窗）</option>',
        '      <option value="0">关闭</option>',
        '    </select>',
        '    <div class="hint">分析完成只在角标累加数字，不弹窗、不抢焦点</div></div>',
        '  <div class="apa-field"><label>最多送入多少条评论</label>',
        '    <input type="number" data-set="maxComments" value="' + Text.escape(s.maxComments) + '"></div>',
        '  <div class="apa-field"><label>自动下滚加载评论次数</label>',
        '    <input type="number" data-set="autoScroll" value="' + Text.escape(s.autoScroll) + '">',
        '    <div class="hint">小红书评论区懒加载，填 0 表示不自动滚动</div></div>',
        '</div>',
        '<div class="apa-set-sec" data-sec-body="prompt">',
        '  <div class="apa-field"><label>提示词预设</label>',
        '    <div class="apa-preset-bar">',
        '      <select data-set="activePreset"></select>',
        '      <button type="button" data-act="preset-new">新建</button>',
        '      <button type="button" data-act="preset-dup">复制</button>',
        '      <button type="button" data-act="preset-del">删除</button>',
        '    </div>',
        '    <div class="apa-preset-list" data-el="presetList"></div>',
        '    <div class="apa-preset-hint">一份预设 = 一套提示词（系统提示词 + 用户提示词）。'
        + '切换预设会立刻生效；改完点「保存」写进这一份。'
        + '「默认 · 事实核查」是内置的，删不掉，但可以改。</div>',
        '  </div>',
        '  <div class="apa-field"><label>预设名称</label>',
        '    <input type="text" class="apa-preset-name" data-set="presetName" placeholder="给这套提示词起个名">',
        '  </div>',
        '  <div class="apa-field"><label>系统提示词</label>',
        '    <textarea data-set="systemPrompt" style="min-height:200px">' + Text.escape(s.systemPrompt) + '</textarea></div>',
        '  <div class="apa-field"><label>用户提示词（用 {{platform}} {{url}} {{account}} {{browserState}} {{post}} {{comments}} {{commentCount}} 占位）</label>',
        '    <textarea data-set="userPrompt" style="min-height:280px">' + Text.escape(s.userPrompt) + '</textarea></div>',
        '</div>',
        '</div>',
        '</div>',
        '<div class="apa-set-foot">',
        '  <button type="button" data-act="set-test">测试网关</button>',
        '  <button type="button" data-act="set-reset">恢复默认提示词</button>',
        '  <button type="button" data-act="set-save" class="primary">保存</button>',
        '</div>'
      ].join('');

      // select 的当前值回显
      const effortSel = box.querySelector('[data-set="reasoningEffort"]');
      if (effortSel) {
        effortSel.value = String(s.reasoningEffort || '');
      }
      const notifySel = box.querySelector('[data-set="notifyEnabled"]');
      if (notifySel) {
        notifySel.value = s.notifyEnabled ? '1' : '0';
      }
      const rowTopEl = box.querySelector('[data-set="rowTop"]');
      if (rowTopEl) {
        rowTopEl.value = String(s.rowTop || 0);
        // 拖动时立刻生效，所见即所得
        DOM.on(rowTopEl, 'input', () => {
          const v = Number(rowTopEl.value) || 0;
          UI.applyRowTop(v);
          const out = rowTopEl.parentElement.querySelector('.apa-rowtop-val');
          if (out) {
            out.textContent = (v > 0 ? '+' : '') + v + ' px';
          }
        });
      }

      // ---- 设置分节切换 ----
      DOM.on(box.querySelector('.apa-set-nav'), 'click', e => {
        const tab = DOM.closest(e.target, '[data-sec]');
        if (!tab) {
          return;
        }
        const name = tab.getAttribute('data-sec');
        box.querySelectorAll('.apa-set-nav [data-sec]').forEach(x => {
          x.classList.toggle('active', x === tab);
        });
        box.querySelectorAll('[data-sec-body]').forEach(x => {
          x.classList.toggle('on', x.getAttribute('data-sec-body') === name);
        });
      });

      // ---- 提示词预设 ----
      const presetSel = box.querySelector('[data-set="activePreset"]');
      const presetList = box.querySelector('[data-el="presetList"]');
      const presetName = box.querySelector('[data-set="presetName"]');

      /** 把预设列表与下拉渲染出来 */
      const renderPresets = () => {
        const list = Presets.all();
        const activeId = Settings.load().activePreset || 'builtin-factcheck';
        if (presetSel) {
          presetSel.innerHTML = list.map(p =>
            '<option value="' + Text.escape(p.id) + '"' + (p.id === activeId ? ' selected' : '') + '>'
            + Text.escape(p.name) + '</option>').join('');
        }
        if (presetName) {
          const cur = list.find(p => p.id === activeId);
          presetName.value = cur ? cur.name : '';
        }
        if (presetList) {
          presetList.innerHTML = list.map(p => {
            const on = p.id === activeId;
            return '<div class="apa-preset-row' + (on ? ' on' : '') + '" data-preset="' + Text.escape(p.id) + '">'
              + '<span class="nm">' + Text.escape(p.name) + '</span>'
              + '<span class="ds">' + Text.escape(p.desc || '') + '</span>'
              + (on ? '<span class="tag on">使用中</span>' : '')
              + (p.builtin ? '<span class="tag">内置</span>' : '')
              + '</div>';
          }).join('');
        }
      };
      renderPresets();

      if (presetSel) {
        DOM.on(presetSel, 'change', () => {
          const p = Presets.activate(presetSel.value);
          if (p) {
            this.toast('已切换到「' + p.name + '」');
          }
          // 切完把文本填进编辑框
          this.buildSettings();
        });
      }
      if (presetList) {
        DOM.on(presetList, 'click', e => {
          const row = DOM.closest(e.target, '[data-preset]');
          if (!row) {
            return;
          }
          const p = Presets.activate(row.getAttribute('data-preset'));
          if (p) {
            this.toast('已切换到「' + p.name + '」');
          }
          this.buildSettings();
        });
      }
      DOM.on(box.querySelector('[data-act="preset-new"]'), 'click', () => {
        const cur = Presets.current();
        const id = 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        Presets.save({
          id: id,
          name: '新预设 ' + (Presets.all().filter(p => !p.builtin).length + 1),
          desc: '',
          system: cur ? cur.system : Settings.load().systemPrompt,
          user: cur ? cur.user : Settings.load().userPrompt,
          builtin: false
        });
        Presets.activate(id);
        this.toast('已新建预设，接着改名字和提示词');
        this.buildSettings();
      });
      DOM.on(box.querySelector('[data-act="preset-dup"]'), 'click', () => {
        const cur = Presets.current();
        if (!cur) {
          return;
        }
        const copy = Presets.duplicate(cur.id);
        if (copy) {
          Presets.activate(copy.id);
          this.toast('已复制为「' + copy.name + '」');
        }
        this.buildSettings();
      });
      DOM.on(box.querySelector('[data-act="preset-del"]'), 'click', () => {
        const cur = Presets.current();
        if (!cur) {
          return;
        }
        if (cur.builtin) {
          this.toast('内置预设删不掉，但可以改它的提示词');
          return;
        }
        Presets.remove(cur.id);
        this.toast('已删除「' + cur.name + '」');
        this.buildSettings();
      });

      DOM.on(box.querySelector('[data-act="set-close"]'), 'click', () => box.classList.remove('open'));
      DOM.on(box.querySelector('[data-act="set-save"]'), 'click', () => {
        const patch = {};
        const NUMERIC = ['maxComments', 'autoScroll', 'maxTokens', 'rowTop', 'concurrency'];
        box.querySelectorAll('[data-set]').forEach(el => {
          const k = el.getAttribute('data-set');
          if (k === 'activePreset' || k === 'presetName') {
            return;
          }
          patch[k] = NUMERIC.indexOf(k) !== -1 ? Number(el.value) : el.value;
        });
        Settings.save(patch);
        if (patch.rowTop !== undefined) {
          UI.applyRowTop(patch.rowTop);
        }
        // 提示词写回当前预设 —— 切走再切回来还在
        const cur = Presets.current();
        if (cur) {
          const name = (presetName && presetName.value || '').trim() || cur.name;
          Presets.save({
            id: cur.id,
            name: name,
            desc: cur.desc || '',
            system: patch.systemPrompt !== undefined ? patch.systemPrompt : cur.system,
            user: patch.userPrompt !== undefined ? patch.userPrompt : cur.user
          });
          Settings.save({ systemPrompt: patch.systemPrompt, userPrompt: patch.userPrompt });
        }
        this.toast('已保存');
        box.classList.remove('open');
      });
      DOM.on(box.querySelector('[data-act="set-reset"]'), 'click', () => {
        // 把当前预设的提示词恢复成出厂默认
        const cur = Presets.current();
        Settings.save({
          systemPrompt: Settings.DEFAULTS.systemPrompt,
          userPrompt: Settings.DEFAULTS.userPrompt,
          model: Settings.DEFAULTS.model,
          reasoningEffort: Settings.DEFAULTS.reasoningEffort,
          maxTokens: Settings.DEFAULTS.maxTokens
        });
        if (cur) {
          Presets.save({
            id: cur.id,
            name: cur.name,
            desc: cur.desc || '',
            system: Settings.DEFAULTS.systemPrompt,
            user: Settings.DEFAULTS.userPrompt
          });
        }
        this.buildSettings();
        this.toast('已恢复默认提示词');
      });
      DOM.on(box.querySelector('[data-act="set-test"]'), 'click', async e => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = '测试中…';
        try {
          const res = await Gateway.ping(Settings.load());
          const models = (res.json && res.json.data) || [];
          const names = models.map(m => m.id).join(', ');
          btn.textContent = '可用';
          this.toast('网关可用 · ' + (names ? names.slice(0, 60) : 'HTTP ' + res.status));
        } catch (error) {
          btn.textContent = '失败';
          this.toast('网关不可用：' + Gateway.explain(error));
        }
        setTimeout(() => {
          btn.disabled = false;
          btn.textContent = '测试网关';
        }, 2500);
      });
    },

    openSettings() {
      this.buildSettings();
      const box = this.el('settings');
      if (box) {
        box.classList.add('open');
      }
    },

    // ---- 历史 ----
    saveHistory(data, analysis) {
      if (!CONFIG.KEEP_HISTORY) {
        return;
      }
      const raw = Store.get('history', []);
      const list = Array.isArray(raw) ? raw : [];
      list.unshift({
        url: data.url,
        title: (data.post && data.post.title) || Text.cut((data.post && data.post.text) || data.url, 60),
        time: DateUtil.format(Date.now()),
        model: Settings.load().model,
        analysis: analysis
      });
      while (list.length > CONFIG.HISTORY_MAX) {
        list.pop();
      }
      Store.set('history', list);
    },

    exportResult() {
      if (!this.lastAnalysis) {
        this.toast('还没有分析结果');
        return;
      }
      const data = this.lastData || {};
      const head = [
        '# 帖子分析',
        '',
        '- 平台：' + (data.platform || ''),
        '- 地址：' + (data.url || ''),
        '- 账号：' + (data.account || ''),
        '- 时间：' + DateUtil.format(Date.now()),
        ''
      ].join('\n');
      DOM.download('post-analysis-' + Date.now() + '.md', head + this.lastAnalysis, 'text/markdown;charset=utf-8');
      this.toast('已导出 Markdown');
    },

    // ---- 主流程：抓取 + 分析 ----
    /**
     * 主流程：抓取 + 分析。
     * focusEl：用户点了某条帖子/评论的 ✦ 时的 DOM 节点。
     *           给了就以它为焦点，并带上它的上下文（父帖、同层讨论）。
     */
    /**
     * 分析当前这条。
     *
     * 只有一条路径：抓快照 → 入队 → 实时看。
     * 没有「前台跑」和「后台跑」两套 —— 用户点 ✦ 之后看到的东西，
     * 和他在页面上点 ✦ 看到的完全一样。
     */
    async analyze(focusEl, unitId) {
      return this.analyzeThis(focusEl, unitId);
    },

    /** 焦点说明：告诉用户这次分析的是帖子还是评论 */
    focusLabel(data) {
      const ctx = data.context;
      const n = (data.comments || []).length;
      if (ctx && ctx.focus && !ctx.focus.isRoot) {
        const anc = ctx.ancestors && ctx.ancestors.length
          ? '（含 ' + ctx.ancestors.length + ' 层上文）'
          : '';
        return '评论 · @' + (ctx.focus.author || '匿名') + anc + ' · ' + n + ' 条评论';
      }
      return (data.platform || '') + ' · ' + n + ' 条评论';
    },

    async verify() {
      if (this.busy || !this.lastAnalysis) {
        return;
      }
      this.busy = true;
      const btn = this.root.querySelector('[data-act="verify"]');
      btn.disabled = true;
      btn.textContent = '复核中…';
      this.setStatus('正在进行对抗式复核…');
      const out = this.el('out');
      out.innerHTML = '<div class="apa-empty">复核中…</div>';

      try {
        const before = this.lastAnalysis;
        const messages = PromptBuilder.buildVerify(before);
        await this.runStream(messages, out);
        // runStream 结束后 this.lastAnalysis 已是复核稿，
        // 把它接在原稿后面，不要用 before 覆盖掉。
        this.lastAnalysis = before + '\n\n---\n\n## 对抗式复核\n\n' + this.lastAnalysis;
        out.innerHTML = Markdown.render(this.lastAnalysis);
        this.saveHistory(this.lastData || {}, this.lastAnalysis);
      } catch (error) {
        const why = Gateway.explain(error);
        this.setStatus('复核出错：' + why, 'err');
        this.toast('复核出错：' + why);
      } finally {
        this.busy = false;
        btn.disabled = false;
        btn.textContent = '对抗式复核';
      }
    },

    /** 跑一次流式请求，把增量渲染到面板 */
    runStream(messages, out) {
      return new Promise((resolve, reject) => {
        let reasoning = '';
        const req = Gateway.stream(
          messages,
          (delta, full, think) => {
            if (typeof think === 'string') {
              reasoning = think;
            }
            // 节流渲染：每 80ms 刷一次
            const now = Date.now();
            if (now - (this._lastRender || 0) > 80) {
              this._lastRender = now;
              out.innerHTML = this.renderStream(full, reasoning);
              out.scrollTop = out.scrollHeight;
            }
          },
          (full, think) => {
            this.lastAnalysis = full;
            this.lastReasoning = think || reasoning;
            out.innerHTML = this.renderStream(full, this.lastReasoning, false);
            if (!full) {
              this.setStatus('模型只输出了思考过程，没有正文（试试调低思考强度或换模型）', 'err');
            } else {
              this.setStatus('完成 · ' + DateUtil.format(Date.now()), 'ok');
            }
            resolve(full);
          },
          error => {
            const why = Gateway.explain(error);
            this.setStatus('失败：' + why, 'err');
            out.innerHTML = '<div class="apa-empty">调用失败：' + Text.escape(why) + '</div>';
            reject(error);
          }
        );
        this._req = req;
      });
    },

    /**
     * 流式渲染：正文在上，思考过程折叠在下。
     * 思考型模型会先吐一大段 reasoning_content，不显示的话
     * 用户会对着空白面板干等。
     */
    renderStream(full, reasoning, streaming) {
      let html = '';
      if (reasoning && reasoning.length > 60) {
        html += '<details class="apa-thinking"' + (streaming === false ? ' open' : '') + '>'
          + '<summary>模型的思考过程（' + reasoning.length + ' 字）</summary>'
          + '<div class="apa-source">' + Text.escape(reasoning) + '</div>'
          + '</details>';
      }
      if (full) {
        html += Markdown.render(full);
      } else {
        html += '<div class="apa-empty">思考中…（模型正在读帖子与评论区）</div>';
      }
      if (streaming !== false) {
        html += '<span class="apa-cursor"></span>';
      }
      return html;
    }
  };

  // ==================================================================
  // 7. 启动
  // ==================================================================
  function registerMenu() {
    if (typeof GM_registerMenuCommand !== 'function') {
      return;
    }
    try {
      GM_registerMenuCommand('打开 AI 分析师', () => UI.open());
      GM_registerMenuCommand('分析当前帖子', () => {
        UI.open();
        UI.analyzeThis();
      });
      GM_registerMenuCommand('设置', () => {
        UI.open();
        UI.openSettings();
      });
    } catch (error) {
      /* 忽略 */
    }
  }

  // 全局实例令牌：重复注入时，新实例换掉令牌，旧实例发现自己过期就把自己收掉。
  const INSTANCE_KEY = '__apaInstance';
  const instanceId = String(Date.now()) + '-' + Math.random().toString(36).slice(2, 8);

  function boot() {
    // 启动期错误要能看见：写进 #apa-debug，不能静默把 boot 打断
    window.addEventListener('error', ev => {
      try {
        let el = document.getElementById('apa-debug');
        if (!el) {
          el = DOM.create('div', { id: 'apa-debug' });
          el.style.display = 'none';
          DOM.mount(el);
        }
        el.textContent = JSON.stringify({
          error: ev.message,
          at: (ev.filename || '').split('/').pop() + ':' + ev.lineno,
          stack: String(ev.error && ev.error.stack || '').slice(0, 400)
        });
      } catch (e) { /* 忽略 */ }
    });
    // 幂等守卫：重复注入（调试、或脚本被重复加载）时，
    // 上一份实例要把自己的浮动球与面板收走，否则页面里会堆一叠按钮。
    try {
      const prev = window[INSTANCE_KEY];
      if (prev && prev.destroy) {
        prev.destroy();
      }
      window[INSTANCE_KEY] = { id: instanceId, destroy: destroyUI };
    } catch (error) {
      /* 忽略 */
    }

    UI.build(true);
    registerMenu();
    Marks.start();
    // 应用上次的图标行偏移
    UI.applyRowTop(Settings.load().rowTop || 0);
    // 后台任务完成时的安静通知
    Worker.notify = (kind, entryId) => {
      Notifier.onWorker(kind, entryId);
      // 面板开着就刷新目录（多了条目 / 状态变了 / 未读数变了）
      if (UI.root && UI.root.style.display !== 'none') {
        UI.renderToc();
        if (UI.tab === 'vault') {
          UI.renderVault();
        }
      }
    };
    Logger.log('已启动 · 平台', PLATFORM);
    // 调试句柄：注入调试（AppleScript）时可以 window.__apa 摸到各层
    // 版本号常驻在页面上：一眼就能确认装的是哪一版，
    // 不用去猜、不用翻脚本文件。
    try {
      const badge = DOM.create('div', { id: 'apa-version', text: 'AI分析 v' + CONFIG.VERSION });
      badge.style.cssText = 'position:fixed;left:8px;bottom:6px;z-index:2147483000;font:11px/1.4 -apple-system,'
        + 'BlinkMacSystemFont,"PingFang SC",sans-serif;color:var(--brand);background:var(--glass);'
        + 'border:1px solid var(--glass-line);border-radius:6px;padding:2px 7px;pointer-events:none;'
        + 'opacity:.8;letter-spacing:.3px;backdrop-filter:saturate(180%) blur(8px)';
      DOM.mount(badge);
    } catch (error) {
      /* 忽略 */
    }

    window.__apa = {
      CONFIG: CONFIG,
      PLATFORM: PLATFORM,
      UI: UI,
      Capture: Capture,
      PromptBuilder: PromptBuilder,
      Gateway: Gateway,
      Settings: Settings,
      Adapter: Adapter,
      Images: Images,
      Marks: Marks,
      Store: Store,
      Status: Status,
      Presets: Presets,
      Vault: Vault,
      Worker: Worker,
      Digest: Digest,
      Notifier: Notifier,
      Exporter: Exporter
    };
  }

  /** 把本实例创建的 DOM 与全局引用全部清掉 */
  function destroyUI() {
    try {
      Marks.stop();
      const f = document.getElementById(FLOAT_ID);
      if (f) {
        f.remove();
      }
      const p = document.getElementById(PAN_ID);
      if (p) {
        p.remove();
      }
      const vb = document.getElementById('apa-version');
      if (vb) {
        vb.remove();
      }
      if (UI.root) {
        UI.root = null;
      }
      if (UI.float) {
        UI.float = null;
      }
      if (window.__apa && window.__apa.UI === UI) {
        delete window.__apa;
      }
    } catch (error) {
      /* 忽略 */
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
