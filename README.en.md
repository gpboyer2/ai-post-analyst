# AI Post Analyst

Fact-check any post as you scroll X or Xiaohongshu: click analyze on a post or comment and hand the post and its comment thread to the AI running on your own machine — what it claims, whether it holds up, what the thread is arguing about, what to do next. Data stays on your machine.

![Platforms](https://img.shields.io/badge/platform-X%20%2F%20Xiaohongshu%20%2F%20generic-7c5cff) ![AI](https://img.shields.io/badge/AI-local%20magpie-7c5cff) · [简体中文](README.md)

## Highlights

- **One-click analysis**: post text, comments, conversation context and images all go to the model — nothing to copy and paste.
- **No verdict for you**: checkable claims are tagged on four levels — corroborated on this page / no evidence on this page / contradicts this page / cannot tell.
- **Comment-level analysis**: click analyze on a comment and it brings the post it replies to, its sibling replies and the post it quotes.
- **Background, non-blocking**: queue it and keep scrolling; a small badge when done, no popups, no focus stealing.
- **Local**: talks only to your local magpie gateway; no page cookies.

## Install

Requires [Tampermonkey](https://www.tampermonkey.net/) and a local [magpie](https://github.com/ponderstone/magpie) gateway.

1. **Install Tampermonkey** — [Chrome](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo) · [Edge](https://microsoftedge.microsoft.com/addons/detail/tampermonkey/iikmkjmpaadaobahmlepeloendndfphd) · [Firefox](https://addons.mozilla.org/firefox/addon/tampermonkey/) · [Safari](https://apps.apple.com/app/tampermonkey/id1482490089)
2. **Install the script** — open `tampermonkey/ai-post-analyst.user.js` and click "Install".
   Update: open the same file again → click Update at the bottom → refresh the post page.
3. **Start the gateway** — `magpie serve --web=127.0.0.1:3430` (or just open the magpie app).
4. **Use it** — open a post page and click analyze at the top-right of a post or comment.

For streaming output, create a key in magpie → Gateway and paste it into the script's Settings → gateway key. Without one it still works, but shows the result only when finished.

## Usage

- Click analyze on a post to analyze the post and its comments.
- Click analyze on a comment to analyze that comment together with the post it replies to, its sibling replies and the post it quotes.
- Results appear in a panel; copy, export, or keep asking follow-ups.
- Running/finished state shows on the button; states survive refresh and tabs.

## Requirements

- Tampermonkey
- A local magpie gateway (default `127.0.0.1:3430`)

## License

MIT
