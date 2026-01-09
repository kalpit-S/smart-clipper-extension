# Smart Clipper

AI-powered web clipper for Obsidian. Extracts content from web pages, generates notes using LLMs, and saves as markdown files.

## Features

- **Site-specific handlers**: Twitter, YouTube, Reddit, Hacker News, ChatGPT, Claude, Gemini, Substack
- **Default handler**: Mozilla Readability for general articles
- **Two modes**: Notes (LLM) and Full (raw content + optional metadata)
- **Single LLM call (Notes mode)**: Notes + metadata extracted together for speed/cost efficiency
- **Images**: Collects page images, sends up to 5 to the model, and appends all to the saved markdown
- **In-page overlay**: Full shows “Saved”; Notes shows a draft editor that auto-saves unless you interact
- **Capture feedback**: On-page highlight flash confirms extraction; transient LLM failures auto-retry once (2s)
- **Keyboard shortcut**: `Alt+Shift+C` (customizable at `chrome://extensions/shortcuts`)
- **Quick modes**: Click icon = Notes. Right-click icon = Full.
- **Clipped indicator**: Icon turns green on pages you've already clipped.
- **Selection as context**: Highlighted text is added if not already in scraped content
- **Duplicate detection**: Skips re-saving the same URL

## Architecture

```
Action click / shortcut → Start clip (Notes by default, Full via context menu)
    ↓
content/registry.js    → Lightweight handler registry
content/handlers/*.js  → Site-specific extraction logic registers itself
content/core.js        → Picks the active handler, extracts content, shows overlays
    ↓
background.js     → (Optional) LLM processes content, generates markdown/draft
    ↓
overlay           → (Optional) show preview / edit draft before saving
    ↓
Downloads         → File saved to clips folder
```

### When handlers are actually needed

**Required (interactivity):**
- **Twitter**: Virtualized list requires caching as user scrolls, "Show more" auto-expansion
- **YouTube**: Must click to open transcript panel

**Useful (structure matters):**
- **HN/Reddit**: Comment threading (who replied to whom)
- **ChatGPT/Claude**: Conversation turns (user vs assistant)

**Probably overkill:**
- **Substack**: Readability already handles articles well

### Default behavior

For most sites, Mozilla Readability extracts content cleanly. The LLM handles any remaining noise.

---

## Future Ideas

### LLM-Guided DOM Selection

Instead of writing site-specific handlers, let the LLM choose what to extract:

```
1. Get DOM skeleton (structure + truncated text)
2. Compress IDs: data-testid="cellInnerDiv" → r1
3. Send to LLM: "Which element contains the article? Comments?"
4. LLM returns: "Article: r12, Comments: r45"
5. Extract those elements
```

**Optimizations:**
- Truncate text blocks (keep first/last 50 chars, remove middle)
- Replace verbose IDs with short tokens
- For containers with many children: `<div id="r1">[47 comments truncated]</div>`
- LLM picks container, we extract all children

**Tradeoffs:**
- Pro: Works on any site without writing handlers
- Pro: Adapts to DOM changes automatically
- Con: Two LLM calls (select + process) = 2x latency/cost
- Con: DOM can still be huge even compressed

**When this would help:**
- As a "smart fallback" when Readability fails
- For sites with complex structures we haven't seen before
- Potentially as primary method if models get faster/cheaper

Not implemented yet - current Readability + handlers approach works well enough.

---

## Setup

1. Load unpacked extension from this folder
2. Go to extension options:
   - Add your OpenRouter API key
   - Set your OpenRouter model (free text, since models change)
   - Use "Test OpenRouter Key" to verify key + model
3. Set output folder (default: `clips`) or configure Obsidian URI output
4. Configure keyboard shortcut at `chrome://extensions/shortcuts` (there’s a button in Settings)

### Notes on modes

- **Notes**: Requires an API key. Produces a notes-style markdown body and metadata in one LLM call.
- **Full**: Saves extracted content as-is. Can optionally run metadata extraction if an API key is set.
