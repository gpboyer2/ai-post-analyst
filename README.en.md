# AI Post Analyst

**One click on any post page hands that post — and its comment thread — to an AI running on your own machine: summary, thread insight, fact-check table, risk notes.**

Nothing leaves your machine — the only outbound request goes to your local [magpie](https://github.com/ponderstone/magpie) gateway (OpenAI-compatible). No cloud vendor in the loop, and not a single byte of page cookies is transmitted.

![Platforms](https://img.shields.io/badge/platform-X%20%2F%20Twitter%20%2F%20Xiaohongshu%20%2F%20generic-7c5cff) ![AI](https://img.shields.io/badge/AI-local%20magpie%20gateway-7c5cff)

[简体中文](README.md) · English

---

## What it solves

The hard part of reading posts isn't *reading* them. It's:

- **Is this actually true?** That "90-day return of 2222%" — what's the source?
- **What are the comments arguing about?** Genuine discussion, or bot slogans, shills, funnel links?
- **What do I do with it?** Which parts to trust, which to verify, which to run from.

This script does all three in one pass, and **doesn't draw the conclusions for you** — it lays out four verdicts — `Corroborated on this page` / `No evidence on this page` / `Contradicts this page` / `Cannot tell` — and lets you decide how much to believe.

---

## What it looks like

### Two analysis targets

This is the part that separates it from an ordinary "AI summarizer":

| What you click | What gets analyzed | What comes along with it |
|---|---|---|
| **The ✦ on a post/comment** | The one you clicked (the main post is just one of them) | The thread it replies to, same-level discussion and the quoted post |
| **The ✦ beside a post or comment** | **That one** post or comment | The post it replies to, the rest of its sibling discussion, the post it quotes |

**Why does clicking a comment need context?**

A comment on its own is often meaningless:

> "I did the same thing last time. Blew up my account."

Without knowing what it replies to, you can't tell whether that's experience, rebuttal, provocation, or bait. So the script hands the model the whole conversation chain:

```
## The thing I want analyzed (this one)
Author: @someone
Level: 1 (0 = main post, 1 = top-level comment, 2+ = reply to a comment)

Content:
巴菲特和芒格的婚姻都不幸福，但芒格要惨的多……

## What was said above it (outermost first)
【Main post · @someone · 2026-11-20 12:00】
This trader's MACD strategy is great, made a chart for convenience……

## The post it quotes
@someone: On the evening of Dec 4, BTC dropped as low as 41,666 at Bitstamp……

## Other replies on the same level (the room's mood)
- @someone (1 like): bro, are you even awake?
- @someone (442 likes): bringing in the next-gen CRM
……
```

With that layer, the model can tell who the comment is arguing with, whether it's backing the main post, or just farming reach.

### Images and quoted links are analyzed too

A post's images often *are* the information — a metrics screenshot, an announcement screenshot. Writing "there is an image here" is the same as telling the model nothing.

So images are fetched and handed to the model as **real image input** (OpenAI multimodal `image_url` blocks), not placeholders. The model reads the numbers out of the chart and cross-checks them against the post's claims.

Quoted links are listed in the prompt with their domain, and the model is told explicitly:

> Do not claim to have opened the link. Say what you infer from the URL and domain, and write "open the link to confirm".

### The panel

**The left column is a table of contents**:

```
▾ 2026-12-06              12 unread · 13 entries
   ● This is the longest bear market in Bitcoin's history…
   ○ Shocked, I heard Qwen4 35B has reached Opus4.8 level…
   ○ it's dark inside
```

Day → which posts you analysed that day, two levels. Each entry is marked **read / unread**: unread is an amber dot, read is a grey hollow ring; each day shows its unread count. Click one and the analysis opens on the right, and it flips to read.

"Analysed" and "read" are different things — while the backend works you may be scrolling something else, so an entry only counts as read once you've actually opened it.

Right: the analysis, streaming in.

**Colours follow your system appearance**: switch macOS between light and dark and the UI follows immediately — no reload, no setting to toggle. The scrollbars are slim and rounded, with a colour tuned for each mode.

---

## Five actions

| Button | What it does |
|---|---|
| **Queue in background** | Snapshot the page, drop it in the queue, **keep browsing** |
| **Adversarial review** | Make the model play the opposite side and tear its own analysis apart |
| **Copy / Export** | The whole analysis to the clipboard, or to a Markdown file |

Plus the **✦ button** scattered over the page (one per post/comment): **always visible**, state-aware, one click to queue.

### One path, and you can watch it the whole way

Click ✦ → snapshot → queued → the panel opens by itself → **the model's thinking and the answer stream in live**.

There's no second "analyze now" button — clicking ✦ starts it, and you watch it run.

Click the spinning **⟳** again and the panel goes straight back to the live output (instead of telling you to wait).

### The five states of ✦

| State | Icon | Look | Click it |
|---|---|---|---|
| Not analyzed | ✦ | purple outline | queue it, analysis starts |
| Queued | ◔ | amber | open the panel, see the queue |
| Analyzing | ⟳ | amber, spinning | **open the panel, watch it live** |
| Analyzed | ✓ | **solid green** | open the previous result |
| Failed | ! | red | open the reason, retry offered |

The state **survives reloads and new tabs** — come back to a post tomorrow and it's still ✓.

**Adversarial review** is the biggest difference between this and a plain "AI summary". It isn't asking again — it forces the model to argue with itself and explicitly list what the original analysis missed.

---

## Queue in background: browse while it works

The real usage looks like this:

1. Spot an unfamiliar post → click its **✦** → analysis starts immediately, keep browsing
2. When the icon becomes ◔ / ⟳, click it again → the panel opens and locates that entry with live output
3. When it becomes ✓, click it → the panel opens and locates that entry, with the analysis text and comments inside

The mechanics:

- **The snapshot is taken at queue time.** Text, comments, context, image URLs. Scroll away, close the tab, it doesn't matter — the analysis runs on the snapshot.
- **The queue is serial.** One request at a time, so it never competes with your browsing.
- **A failure only marks that entry** — it doesn't block the rest. Failed entries offer a retry when opened.

There's also a permanent **version badge** in the bottom-left corner (`AI分析 v2026.12.0643`) so you can tell at a glance which build is installed.

---

## Directory

The left column lists analyzed entries by day. Each day is a collapsible block; expand it to see that day's entries with source, author, time, status and the full analysis, marked read/unread. Click one to show its analysis on the right.

**Export** (top-right of the panel) exports only the **current analysis**: a Markdown file with platform, URL, account, time and the full result. What you do with it afterwards is yours.

### What this script does not do

**Does**: one-click analysis (snapshot → concurrent analysis) · status icon changes · a by-day directory · export of the current result.

**Does not** (deliberately out of scope):
- turn a day's reading into "your own take"
- write a publishable post for you
- produce drafts, outlines, or topic suggestions
- express an opinion on your behalf

---

## Follow-up comments

The result area has two parts: the analysis text on top, and comments below. Your follow-up is answered by the model with the original captured material, the existing analysis and the conversation so far — it does not rerun the full analysis. Comments belong to that entry and survive closing the panel.

An entry is analyzed only once: opening a queued, running or done item only shows its existing result.

---

## Install

### 1. Install Tampermonkey

[Chrome](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo) · [Edge](https://microsoftedge.microsoft.com/addons/detail/tampermonkey/iikmkjmpaadaobahmlepeloendndfphd) · [Firefox](https://addons.mozilla.org/firefox/addon/tampermonkey/) · [Safari](https://apps.apple.com/app/tampermonkey/id1482490089)

### 2. Install the script

Open `tampermonkey/ai-post-analyst.user.js`; Tampermonkey pops up an install page — click **Install**.

**Updating later**: open the same file again → the *Update userscript* page appears → click **Update** (the button at the bottom of the page, not the small "Install" icon in the top right).

To confirm which build is installed, look at the version badge in the **bottom-left of the page**: `AI分析 v2026.12.0643`. Reload to see it.

### 3. Make sure your local magpie is running

```bash
magpie serve --web=127.0.0.1:3430
```

Or just open the magpie app (it listens on `127.0.0.1:3430` by default).

Self-check:

```bash
curl -s http://127.0.0.1:3430/v1/models | head -c 200
```

If you see `group/vigorously-ai`, the gateway is ready.

### 4. (Recommended) Create a gateway key

In magpie, go to **Gateway → Gateway keys**, create one, and paste it into the script's **Settings → Gateway key**.

It works without a key — loopback calls to magpie aren't key-gated — but a key is more robust.

### 5. (Important) Allowlist the site in magpie

magpie **rejects any web page calling its gateway** by default (so a random page you visit can't spend your quota). You have to allowlist it:

**magpie → Settings → Network & Sharing → Web → Add**

Add each of:

```
https://x.com
https://www.xiaohongshu.com
```

### 6. Open a post page

Every post/comment has a purple ✦ at its top right. Click it to analyze that one.

---

## What it grabs, and what it doesn't

### Grabs

- Main post: text, author, timestamp, images, quoted post, external links
- Comments: up to a configurable cap (default 80), with author / likes / timestamp / nesting depth
- The conversation context of whatever you clicked
- Your logged-in account handle (just the `@name`, never cookies)

### Doesn't

- **Never transmits cookies.** Only the account handle ends up in the prompt.
- **Doesn't fetch any external link.** It reasons about URLs from their text and domain, and labels that reasoning as inference.
- **Doesn't send anything anywhere except `127.0.0.1:3430`.**
- **Doesn't read other pages' content** to fill gaps — only what's already rendered on the page you're looking at.

---

## Where the fact-check table comes from

The model is asked to verify each claim **against the page itself**, not against the world. That's why the verdicts are phrased as they are — and why every row carries a concrete next step:

| Verdict | Meaning |
|---|---|
| `Corroborated on this page` | The page contains evidence for it |
| `No evidence on this page` | The page says nothing either way |
| `Contradicts this page` | Something on the page says otherwise |
| `Cannot tell` | Not decidable from this page |

Plus a **how to verify** column: the specific document, database, announcement, or dataset that would settle the question.

This is deliberate. The script's job is to tell you **what's still unverified and where to look** — not to pretend the page is the world.

---

## Things you can tune

Settings are split into three sections: **Gateway & model** / **Prompt** / **Interface & notifications**.

### Prompts (manageable, switchable)

The **Prompt** section is where you manage how the model analyses things.

**A preset = one set of prompts** (system prompt + user prompt):

| Action | What it does |
|---|---|
| **New** | Copy the current set and reshape it — e.g. "only the numbers, no opinions" |
| **Switch** | Pick from the dropdown, or click a row in the list — takes effect immediately |
| **Duplicate / Delete** | Duplicate to experiment; the built-in one can't be deleted, but it can be edited |
| **Rename** | Give each set a name you'll recognise |
| **Save** | Writes back to **the current preset** — switch away and back, it's still there |

The built-in preset is called "默认 · 事实核查" (default · fact-check): the four verdicts plus a concrete verification action per row.

Placeholders available in the user prompt:
`{{platform}}` `{{url}}` `{{account}}` `{{browserState}}` `{{post}}` `{{comments}}` `{{commentCount}}`

| Setting | Default | Notes |
|---|---|---|
| **Reasoning effort** | `low` | `high` burns most of the output budget on thinking and truncates the body. Measured. |
| **Images** | on, max 4 | Image analysis via the model's multimodal input |
| **Max comments** | 80 | Threads get long fast |
| **Auto-scroll for comments** | 3 | Required on Xiaohongshu (lazy-loaded); set to 0 on X |
| **Status icon** | on | The ✦ icon changes state, never a popup |

---

## FAQ

**The script doesn't appear on X.**
X's 2026 redesign stripped `data-testid`; the script matches on semantic selectors instead. If a page renders in an unusual layout, the ✦ may not attach — report the URL.

**Xiaohongshu returns 404.**
Detail pages need an `xsec_token`. Click through from the feed instead of typing the URL.

**The analysis is cut off.**
Lower `reasoning effort` first, or raise `maxTokens`. `high` effort is the usual culprit.

**"Failed to fetch" / CORS errors.**
Your site isn't allowlisted in magpie, or you're on `https` while the gateway is on `http` — the script tries `GM_xmlhttpRequest` first and falls back to `fetch`, but the allowlist entry is still required.

**Does it work in a private window / incognito?**
Tampermonkey needs to be allowed in incognito, and the local gateway is reachable — but `GM_setValue` may not persist. Use a normal window for persistent analysis state.

**Can I use a different model?**
Yes — set the model name in Settings. Any OpenAI-compatible route your magpie exposes works. The default is `group/vigorously-ai`.

**Is this related to x-bookmark-vault?**
Same author, different job. That one saves posts into a searchable vault; this one *reads* posts with a local AI. They don't share code, but they share the same principle: your browsing data stays on your machine.

---

## Technical notes

### Layers

```
Utils      → Text / DOM / DateUtil / UrlUtil / Markdown / Store
Capture    → XAdapter / XhsAdapter / GenericAdapter, plus Capture
Images     → fetch post media into data URLs for the model
Gateway    → magpie client, SSE incremental parsing, two request channels
Prompt     → PromptBuilder assembles the multimodal message
UI         → post icons, panel, marks, export of current result
```

### Two request channels

1. `GM_xmlhttpRequest` — the primary. Unaffected by mixed content and CORS.
2. `fetch` — the fallback, used when the GM channel is unavailable.

### SSE incremental parsing

The gateway streams. The parser tracks how much of the buffer has already been consumed, so no chunk is duplicated and no line is lost when a delta splits mid-line.

### Platform quirks handled

| Quirk | Symptom | Handling |
|---|---|---|
| X's 2026 redesign removed `data-testid` | Selectors break | Match on semantic attributes instead |
| Quoted tweets nest *inside* the quoting comment's `<article>` | Quote text bleeds into comment text | Exclude nodes whose closest `<article>` isn't the current one |
| The same conversation renders twice on `/photo/1` | Duplicate main post | Dedupe by status id |
| "Replying to @x" isn't in the DOM | Context lost | Reconstructed from the captured tree |
| Xiaohongshu renders the note's and each comment's like counts identically | You get the first comment's count | Exclude `.comment-item` containers |
| Xiaohongshu's sidebar shows only "我" | No nickname to read | Report it honestly, never invent one |

### Idempotency

Re-injecting the script (debugging, or a duplicate load) tears down the previous instance's UI first, so you don't get a stack of panels or marks.

### Self-healing ✦ buttons

X re-renders whole blocks. The script re-attaches the buttons within 1.5 s and removes the ones whose post is gone.

### Quote chains dug to the end, X Articles read in full

- **Quote chains**: when a post quotes a post that quotes another post, the script walks the chain **recursively to the end** (up to 5 levels) via the syndication endpoint. Every layer's text, full long-post body and link card reach the model, labelled with its depth and who quoted whom.
- **X Articles**: when a post links to an X long-form article (`x.com/<handle>/article/<id>` or `/i/article/<id>`), the script opens it in a hidden same-origin iframe and hands the model the **full text plus the links inside it**.

If something can't be fetched, the script leaves it empty rather than inventing content.

### Only real replies count as comments

The other posts on a timeline have nothing to do with the post being analyzed, so they are **never captured**:

- Conversation page (`/status/<id>`) → the replies in the comment thread are handed to the model as comment material
- Timeline / search / list pages → the other posts are not captured at all, so they never show up in the analysis

That keeps the model from mistaking unrelated posts for "what everyone is saying" — which would be a hallucination.

---

## Tests

`tests/` holds a fixture page that replays captured capture-results, so the whole pipeline can be exercised without installing the script into a live site. See [tests/README.md](tests/README.md).

## Contributing

**The most valuable feedback is "the ✦ button doesn't appear on this site"** — that means
the DOM and the adapter don't line up, and a fix helps everyone. Please include the site URL,
browser version, script version (the badge in the bottom-left), and a screenshot. A picture
beats a paragraph.

For code changes, new sites, or new actions, see [CONTRIBUTING.md](CONTRIBUTING.md).
Contributions are released under MIT.

## License

MIT
