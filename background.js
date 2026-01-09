// Smart Clipper - Background Service Worker
// Handles LLM calls and file downloads

// ============================================
// CONFIGURATION
// ============================================

const DEFAULT_SETTINGS = {
  outputMethod: 'download', // 'download' or 'obsidian'
  outputFolder: 'clips',
  obsidianVault: '',
  obsidianFolder: '',
  obsidianFolderPresets: [],
  openrouterModel: 'google/gemini-3-flash-preview',
  apiKey: '',
  extractMetadata: true,
  lastClipModeByHost: {},
  lastClipMode: 'notes', // 'notes' or 'full' (remembered automatically)
  showOverlay: true,
  overlaySeconds: 15
};

// ============================================
// STORAGE HELPERS
// ============================================

async function getSettings() {
  const data = await chrome.storage.local.get(['settings']);
  return { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
}

async function saveSettings(settings) {
  const current = await getSettings();
  const merged = { ...current, ...(settings || {}) };
  await chrome.storage.local.set({ settings: merged });
}

// ============================================
// LLM API CALLS
// ============================================

const activeClipControllers = new Map(); // requestId -> AbortController
const scheduledClips = new Map(); // requestId -> timeoutId
const MAX_CLIP_HISTORY = 2000;
const MAX_MODEL_IMAGES = 5;
const ACTION_ICON_DEFAULT = {
  16: 'icons/icon16.png',
  32: 'icons/icon32.png',
  48: 'icons/icon48.png',
  128: 'icons/icon128.png'
};
const ACTION_ICON_CLIPPED = {
  16: 'icons/icon16-clipped.png',
  32: 'icons/icon32-clipped.png',
  48: 'icons/icon48-clipped.png',
  128: 'icons/icon128-clipped.png'
};

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }

    const timeout = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timeout);
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    }
  });
}

function isTransientError(err) {
  if (!err) return false;
  if (err.name === 'AbortError') return false;
  const status = err.status;
  if (status === 429) return true;
  if (status >= 500 && status <= 599) return true;
  const message = String(err.message || err);
  return /network|failed to fetch|timeout|timed out|econnreset|eai_again/i.test(message);
}

function safeSendProgress(requestId, stage, detail) {
  if (!requestId) return;
  try {
    chrome.runtime.sendMessage({
      action: 'clipProgress',
      requestId,
      stage,
      detail: detail || ''
    });
  } catch {}
}

function parseJsonOrThrow(text, sourceLabel) {
  if (typeof text !== 'string') {
    throw new Error(`${sourceLabel} returned non-text JSON payload`);
  }

  try {
    return JSON.parse(text);
  } catch (e) {
    const match = text.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {}
    }

    const snippet = text.replace(/\s+/g, ' ').trim().slice(0, 500);
    throw new Error(`${sourceLabel} returned invalid JSON: ${snippet}`);
  }
}

function normalizeUrl(rawUrl) {
  if (!rawUrl) return '';
  try {
    const url = new URL(rawUrl);
    url.hash = '';
    return url.toString();
  } catch {
    return rawUrl;
  }
}

function appendImagesToContent(content, images, mode) {
  const unique = Array.isArray(images)
    ? [...new Set(images.filter(Boolean))]
    : [];
  if (unique.length === 0) return content;

  const missing = unique.filter(url => !content.includes(url));
  if (missing.length === 0) return content;

  const hasImagesHeader = /(^|\n)## Images\b/i.test(content);
  const header = hasImagesHeader ? '## Source Images' : '## Images';
  const spacer = content.endsWith('\n') ? '\n' : '\n\n';
  const imageBlock = missing.map(url => `![](${url})`).join('\n');

  return `${content}${spacer}${header}\n\n${imageBlock}`;
}

async function getClipHistory() {
  const data = await chrome.storage.local.get(['clipHistoryByUrl', 'clipHistoryOrder']);
  const byUrl = data.clipHistoryByUrl && typeof data.clipHistoryByUrl === 'object'
    ? data.clipHistoryByUrl
    : {};
  const order = Array.isArray(data.clipHistoryOrder) ? data.clipHistoryOrder : [];
  return { byUrl, order };
}

async function findDuplicateClip(rawUrl) {
  const normalized = normalizeUrl(rawUrl);
  if (!normalized) return null;
  const { byUrl } = await getClipHistory();
  const match = byUrl[normalized];
  return match ? { ...match, url: normalized } : null;
}

function setActionIcon(tabId, clipped) {
  if (!tabId) return;
  const path = clipped ? ACTION_ICON_CLIPPED : ACTION_ICON_DEFAULT;
  try {
    chrome.action.setIcon({ tabId, path });
  } catch {}
}

async function setActionIconForTab(tabId, url) {
  if (!tabId) return;
  if (!url || !/^https?:/i.test(url)) {
    setActionIcon(tabId, false);
    return;
  }

  const normalized = normalizeUrl(url);
  if (!normalized) {
    setActionIcon(tabId, false);
    return;
  }

  const { byUrl } = await getClipHistory();
  setActionIcon(tabId, Boolean(byUrl[normalized]));
}

async function updateActiveTabIcon() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) await setActionIconForTab(tab.id, tab.url);
  } catch {}
}

async function recordClip(rawUrl, info) {
  const normalized = normalizeUrl(rawUrl);
  if (!normalized) return;

  const { byUrl, order } = await getClipHistory();
  if (!byUrl[normalized]) {
    order.push(normalized);
  }
  byUrl[normalized] = info;

  while (order.length > MAX_CLIP_HISTORY) {
    const oldest = order.shift();
    if (oldest) delete byUrl[oldest];
  }

  await chrome.storage.local.set({
    clipHistoryByUrl: byUrl,
    clipHistoryOrder: order
  });
}

async function setLastClipMode(mode) {
  const normalized = mode === 'full' ? 'full' : 'notes';
  const current = await getSettings();
  await chrome.storage.local.set({
    settings: { ...current, lastClipMode: normalized }
  });
}

function getHostFromUrl(url) {
  if (!url) return '';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

async function setLastClipModeForHost(host, mode) {
  if (!host) return;
  const normalized = mode === 'full' ? 'full' : 'notes';
  const current = await getSettings();
  const byHost = { ...(current.lastClipModeByHost || {}) };
  byHost[host] = normalized;
  await chrome.storage.local.set({
    settings: { ...current, lastClipModeByHost: byHost, lastClipMode: normalized }
  });
}

// JSON Schemas for structured outputs
const SCHEMAS = {
  // Combined schema for notes mode - single LLM call for everything
  notesAndMetadata: {
    name: 'notes_and_metadata',
    strict: true,
    schema: {
      type: 'object',
      properties: {
        notes: { type: 'string', description: 'Detailed notes in markdown format' },
        title: { type: 'string', description: 'Clean, descriptive title' },
        author: { type: 'string', description: 'Primary author name. For AI chats, use AI name (ChatGPT, Claude, Gemini).' },
        published: { type: ['string', 'null'], description: 'Publication date in YYYY-MM-DD format, or null if unknown' },
        type: {
          type: 'string',
          enum: ['thread', 'article', 'video', 'audio', 'chat'],
          description: 'Content type'
        },
        summary: { type: 'string', description: '2-3 sentence summary for frontmatter' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of 5-10 tags starting with "clippings"'
        },
        slug: { type: 'string', description: '3-5 words, lowercase, hyphenated for filename' }
      },
      required: ['notes', 'title', 'author', 'published', 'type', 'summary', 'tags', 'slug'],
      additionalProperties: false
    }
  },
  // Metadata only - for full mode (no notes needed)
  metadata: {
    name: 'metadata',
    strict: true,
    schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Clean, descriptive title. Generate a better one if page title is bad.' },
        author: { type: 'string', description: 'Primary author full name. For AI chats, use AI name (ChatGPT, Claude, Gemini).' },
        published: { type: ['string', 'null'], description: 'Publication date in YYYY-MM-DD format, or null if unknown' },
        type: {
          type: 'string',
          enum: ['thread', 'article', 'video', 'audio', 'chat'],
          description: 'Content type: thread (social media), article (blogs/news), video, audio, chat (AI transcripts)'
        },
        summary: { type: 'string', description: 'Exactly 3 sentences: What it is about. Key insight or claim. Why it matters.' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of 5-10 tags. First must be "clippings". Include: topics (lowercase-hyphenated), tickers (UPPERCASE), people (lastname), concepts (lowercase-hyphenated).'
        },
        slug: { type: 'string', description: '3-5 words from title, lowercase, hyphenated. Prioritize names/key terms. E.g., karpathy-llm-year-review' }
      },
      required: ['title', 'author', 'published', 'type', 'summary', 'tags', 'slug'],
      additionalProperties: false
    }
  },
};

async function callOpenRouter(prompt, apiKey, model, schemaName = 'metadata', images = [], signal) {
  const schema = SCHEMAS[schemaName] || SCHEMAS.metadata;
  const extensionOrigin = new URL(chrome.runtime.getURL('')).origin;

  // Build message content - text only or multimodal with images
  let messageContent;
  if (images.length > 0) {
    // Multimodal: text + images
    console.log(`[SmartClipper] Building multimodal request with ${images.length} images`);
    messageContent = [
      { type: 'text', text: prompt },
      ...images.map(url => ({
        type: 'image_url',
        image_url: { url }
      }))
    ];
  } else {
    // Text only
    messageContent = prompt;
  }

  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
      'HTTP-Referer': extensionOrigin,
      'X-Title': 'Smart Clipper'
    },
    signal,
    body: JSON.stringify({
      model: model || 'google/gemini-3-flash-preview',
      messages: [{ role: 'user', content: messageContent }],
      response_format: {
        type: 'json_schema',
        json_schema: schema
      }
    })
  });

  if (!response.ok) {
    const error = await response.text();
    const err = new Error(`OpenRouter API error (${response.status}): ${error}`);
    err.status = response.status;
    err.body = error;
    throw err;
  }

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;

  if (!content) {
    throw new Error('No response from OpenRouter');
  }

  return parseJsonOrThrow(content, 'OpenRouter');
}

async function callLLM(prompt, settings, schemaName = 'metadata', images = [], signal, requestId = null) {
  const { apiKey, openrouterModel } = settings;

  if (!apiKey) {
    throw new Error('No API key configured. Go to extension options to set one.');
  }

  const attempt = async () =>
    callOpenRouter(prompt, apiKey, openrouterModel, schemaName, images, signal);

  try {
    return await attempt();
  } catch (e) {
    if (isTransientError(e)) {
      safeSendProgress(requestId, 'retry', 'LLM request failed, retrying in 2s...');
      await sleep(2000, signal);
      return attempt();
    }
    throw e;
  }
}

// ============================================
// CONTENT PROCESSING (Single LLM call)
// ============================================

// Shared preamble for all content types
const PREAMBLE = `I'm building a personal knowledge base. I will never read the original - this note is my only record.

Capture detailed notes including: specific claims, predictions, surprising facts, unusual details, contrarian views, and anything that might connect to other information later. Err on the side of including more. A seemingly minor detail could be the most valuable part.`;

const MARKDOWN_STYLE = `
Formatting rules:
- Output clean Markdown only (no HTML)
- Use headings with "##" and "###" (avoid "#")
- Prefer bullet lists for dense info
- Use fenced code blocks (triple backticks) for code
- Tables are OK when they improve clarity`;

// Shared metadata instructions
const METADATA_INSTRUCTIONS = `
METADATA to extract:
- title: Clean, descriptive title for this content
- author: Primary author's name (for Twitter use poster's name, for AI chats use "ChatGPT"/"Claude"/"Gemini")
- published: Publication date as YYYY-MM-DD, or null if unknown
- type: One of "thread" (Twitter/Reddit), "article" (blogs/news), "video", "audio", "chat"
- summary: 2-3 sentences - what it's about, key insight, why it matters
- tags: 5-10 tags, first MUST be "clippings". Prefer these when they fit:
  ai-capabilities, ai-timeline, ai-coding, ai-agents, semiconductors, investing,
  energy, robotics, longevity, career, prediction-markets, entertainment, crypto,
  china, defense, startups, saas
  Use UPPERCASE for tickers (NVDA, TSLA), lowercase for people (karpathy, altman)
- slug: 3-5 words for filename, lowercase-hyphenated (e.g., "karpathy-llm-review")`;

/**
 * Process content - creates notes AND extracts metadata in a single LLM call
 * Returns { notes, title, author, published, type, summary, tags, slug }
 */
async function processContent(content, url, existingMetadata, settings, handler, images = [], guidance = null, signal = null, requestId = null) {
  const hasImages = images.length > 0;
  let prompt;

  const guidanceBlock = guidance
    ? `
USER GUIDANCE (prioritize this when writing notes):
${guidance}`
    : '';

  const imageUrlBlock = hasImages
    ? `
IMAGE URLS (use these exact URLs when embedding images):
${images.map((img, idx) => `Image ${idx + 1}: ${img}`).join('\n')}

IMAGE RULES:
- Embed images with Markdown: ![](URL)
- Place images near the text that references them, or under "## Images" with short captions
- Never invent URLs; use only the list above`
    : '';

  if (handler === 'twitter') {
    // Twitter-specific prompt
    const imageInstructions = hasImages ? `
IMAGES: This thread contains ${images.length} image(s). For each image:
- Describe what's shown (charts, screenshots, memes, etc.)
- Extract any text, data, or numbers visible
- Note how the image relates to the tweet content
- Embed the image using its URL when relevant` : '';

    prompt = `${PREAMBLE}

Process this Twitter thread - create notes AND extract metadata.
${imageInstructions}
${guidanceBlock}
${imageUrlBlock}
${MARKDOWN_STYLE}

NOTES format:
- PRESERVE the original poster's tweet(s) VERBATIM as blockquotes (> prefix)
- Use "claims", "argues", "suggests" - not stating opinions as facts
- Include specific numbers, @handles, and key terms
- For SHORT threads (1-3 tweets): "## Original Post" then "## Discussion"
- For LONG threads (4+ tweets): Add "## Key Claims" section
- If images present: "## Images" section with descriptions
- Discussion: ONLY include substantive replies (counterarguments, insights, new info)
- SKIP generic praise, empty reactions, simple agreement
- Omit empty sections
${METADATA_INSTRUCTIONS}

URL: ${url}
Existing metadata hints: ${JSON.stringify(existingMetadata, null, 2)}

Content:
${content}`;

  } else if (handler === 'chatgpt' || handler === 'claude' || handler === 'gemini') {
    // AI chat prompt
    prompt = `${PREAMBLE}

Process this AI conversation - create notes AND extract metadata.
${guidanceBlock}
${imageUrlBlock}
${MARKDOWN_STYLE}

NOTES format:
- Capture the key questions asked and insights from the responses
- Be detailed and comprehensive.
- Include specific code snippets, commands, or technical details if present
- Note any corrections, clarifications, or back-and-forth refinements
- Extract actionable takeaways and solutions
- Quote particularly useful explanations verbatim
${METADATA_INSTRUCTIONS}

URL: ${url}
Existing metadata hints: ${JSON.stringify(existingMetadata, null, 2)}

Content:
${content}`;

  } else if (handler === 'youtube') {
    // YouTube prompt
    prompt = `${PREAMBLE}

Process this YouTube video transcript - create notes AND extract metadata.
${guidanceBlock}
${imageUrlBlock}
${MARKDOWN_STYLE}

NOTES format:
- Extract key points, claims, and arguments made
- Include specific timestamps if mentioned
- Capture memorable quotes and phrases
- Note any demonstrations, examples, or case studies
- Include specific numbers, statistics, or data points
- Summarize actionable advice or recommendations
${METADATA_INSTRUCTIONS}

URL: ${url}
Existing metadata hints: ${JSON.stringify(existingMetadata, null, 2)}

Content:
${content}`;

  } else if (handler === 'reddit') {
    // Reddit prompt
    prompt = `${PREAMBLE}

Process this Reddit post and comments - create notes AND extract metadata.
${guidanceBlock}
${imageUrlBlock}
${MARKDOWN_STYLE}

NOTES format:
- Capture the main post's thesis or question
- Extract the most valuable comments (insights, expertise, counterarguments)
- Include specific data, links, or resources mentioned
- Note consensus views vs contrarian opinions
- Skip low-effort comments, jokes (unless particularly insightful), and repetitive points
${METADATA_INSTRUCTIONS}

URL: ${url}
Existing metadata hints: ${JSON.stringify(existingMetadata, null, 2)}

Content:
${content}`;

  } else if (handler === 'hackernews') {
    // Hacker News prompt
    prompt = `${PREAMBLE}

Process this Hacker News discussion - create notes AND extract metadata.
${guidanceBlock}
${imageUrlBlock}
${MARKDOWN_STYLE}

NOTES format:
- Summarize the linked article/topic if context is provided
- Extract the most insightful comments (HN often has expert perspectives)
- Highlight technical details, industry insights, and first-hand experiences
- Note contrarian views and debates between commenters
- Include specific recommendations (tools, books, resources) mentioned
- Capture any insider knowledge or "I worked on this" perspectives
- Skip low-value comments, jokes, tangents, and "me too" responses
- Preserve notable usernames if they're known experts or founders
${METADATA_INSTRUCTIONS}

URL: ${url}
Existing metadata hints: ${JSON.stringify(existingMetadata, null, 2)}

Content:
${content}`;

  } else if (handler === 'substack') {
    // Substack/newsletter prompt
    prompt = `${PREAMBLE}

Process this Substack/newsletter article - create notes AND extract metadata.
${guidanceBlock}
${imageUrlBlock}
${MARKDOWN_STYLE}

NOTES format:
- Capture the author's main thesis and arguments
- Extract specific claims with supporting evidence
- Note predictions, timelines, and forward-looking statements
- Include notable quotes that capture the author's voice
- Highlight contrarian or non-obvious takes
- Capture any data, statistics, or research cited
- Note recommendations (books, tools, resources, people to follow)
- If the author shares personal experience or insider knowledge, capture it
${METADATA_INSTRUCTIONS}

URL: ${url}
Existing metadata hints: ${JSON.stringify(existingMetadata, null, 2)}

Content:
${content}`;

  } else {
    // General/article prompt (default)
    prompt = `${PREAMBLE}

Process this content - create detailed notes AND extract metadata.
${guidanceBlock}
${imageUrlBlock}
${MARKDOWN_STYLE}

NOTES - what to capture:
- Core thesis and arguments
- Specific claims with evidence (numbers, data, sources)
- Predictions and timelines
- Surprising or non-obvious insights
- Unusual details that might connect to other things later
- Contrarian views or minority positions
- Who said what (names, credentials, affiliations)
- Specific examples and anecdotes

Be thorough. Include things that might seem minor - a throwaway comment could be the most valuable signal.
Format with clear sections. Use bullet points. Quote notable phrases verbatim.
${METADATA_INSTRUCTIONS}

URL: ${url}
Existing metadata hints: ${JSON.stringify(existingMetadata, null, 2)}

Content:
${content}`;
  }

  try {
    console.log(`[SmartClipper] Processing content with handler: ${handler}`);
    const result = await callLLM(prompt, settings, 'notesAndMetadata', images, signal, requestId);

    return {
      notes: result.notes || '',
      title: result.title || existingMetadata.title || 'Untitled',
      author: result.author || existingMetadata.author || 'Unknown',
      published: result.published || existingMetadata.published || null,
      type: result.type || 'article',
      summary: result.summary || '',
      tags: result.tags || ['clippings'],
      slug: result.slug || 'untitled-clip'
    };
  } catch (e) {
    console.error('[SmartClipper] Content processing failed:', e);
    throw e;
  }
}

/**
 * Extract metadata only (for full mode - no notes needed)
 */
async function extractMetadataOnly(content, url, existingMetadata, settings, handler, guidance = null, signal = null, requestId = null) {
  const guidanceBlock = guidance
    ? `
User guidance:
${guidance}`
    : '';

  const prompt = `Extract metadata from this content.
${METADATA_INSTRUCTIONS}
${guidanceBlock}

URL: ${url}
Source type: ${handler || 'unknown'}
Existing metadata: ${JSON.stringify(existingMetadata, null, 2)}

Content (first 6000 chars):
${content.slice(0, 6000)}`;

  try {
    const result = await callLLM(prompt, settings, 'metadata', [], signal, requestId);
    return {
      title: result.title || existingMetadata.title || 'Untitled',
      author: result.author || existingMetadata.author || 'Unknown',
      published: result.published || existingMetadata.published || null,
      type: result.type || 'article',
      summary: result.summary || '',
      tags: result.tags || ['clippings'],
      slug: result.slug || 'untitled-clip'
    };
  } catch (e) {
    console.error('[SmartClipper] Metadata extraction failed:', e);
    return {
      title: existingMetadata.title || 'Untitled',
      author: existingMetadata.author || 'Unknown',
      published: existingMetadata.published || null,
      type: 'article',
      summary: '',
      tags: ['clippings'],
      slug: 'untitled-clip'
    };
  }
}

// ============================================
// FILE GENERATION
// ============================================

function generateFilename(metadata) {
  // Compact date format: YYMMDD
  const now = new Date();
  const yy = String(now.getFullYear()).slice(2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const date = `${yy}${mm}${dd}`;

  // Use LLM-generated slug, or sanitize title as fallback
  let slug = metadata.slug;
  if (!slug || slug === 'untitled-clip') {
    slug = (metadata.title || 'untitled')
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .slice(0, 50);
  }

  // Ensure slug is filesystem-safe
  slug = slug
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);

  // Slug first, date suffix for readability
  return `${slug}-${date}.md`;
}

function generateMarkdown(content, metadata, url, userNote = null) {
  const clippedDate = new Date().toISOString().split('T')[0];
  const characterCount = content.length;

  const yamlString = (value) =>
    String(value || '')
      .replace(/\r?\n/g, ' ')
      .replace(/"/g, '\\"')
      .trim();

  // Build YAML frontmatter
  const lines = ['---'];

  // Required fields
  lines.push(`title: "${yamlString(metadata.title || 'Untitled')}"`);
  lines.push(`source: "${yamlString(url)}"`);
  lines.push(`author: "${yamlString(metadata.author || 'Unknown')}"`);

  // Published date (optional)
  if (metadata.published) {
    lines.push(`published: ${metadata.published}`);
  }

  // Clipped date (always today)
  lines.push(`clipped: ${clippedDate}`);

  // Type
  lines.push(`type: ${metadata.type || 'article'}`);

  // Summary
  if (metadata.summary) {
    lines.push(`summary: "${yamlString(metadata.summary)}"`);
  }

  // Character count
  lines.push(`characters: ${characterCount}`);

  // Tags as YAML array
  if (metadata.tags && metadata.tags.length > 0) {
    lines.push('tags:');
    metadata.tags.forEach(tag => {
      lines.push(`  - "${yamlString(tag)}"`);
    });
  }

  lines.push('---');
  lines.push('');

  // User context note (if provided)
  if (userNote) {
    lines.push('## Context');
    lines.push(userNote);
    lines.push('');
  }

  // Content
  lines.push(content);

  return lines.join('\n');
}

// ============================================
// FILE SAVING (Download or Obsidian URI)
// ============================================

async function saveFile(content, filename, settings) {
  if (settings.outputMethod === 'obsidian') {
    return saveToObsidian(content, filename, settings);
  } else {
    return downloadFile(content, filename, settings.outputFolder);
  }
}

async function downloadFile(content, filename, folder) {
  const fullPath = folder ? `${folder}/${filename}` : filename;

  console.log(`[SmartClipper] Downloading to ${fullPath}`);

  const blobUrlSupported = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
  const url = blobUrlSupported
    ? URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }))
    : `data:text/markdown;charset=utf-8,${encodeURIComponent(content)}`;

  const downloadId = await chrome.downloads.download({
    url,
    filename: fullPath,
    saveAs: false,
    conflictAction: 'uniquify'
  });

  // Best-effort cleanup for blob URLs.
  if (blobUrlSupported) {
    const revoke = () => {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    };

    const onChanged = (delta) => {
      if (delta.id !== downloadId) return;
      const state = delta.state?.current;
      if (state === 'complete' || state === 'interrupted') {
        chrome.downloads.onChanged.removeListener(onChanged);
        revoke();
      }
    };

    chrome.downloads.onChanged.addListener(onChanged);
    setTimeout(() => {
      chrome.downloads.onChanged.removeListener(onChanged);
      revoke();
    }, 60_000);
  }
}

async function saveToObsidian(content, filename, settings) {
  const vault = settings.obsidianVault;
  if (!vault) {
    throw new Error('Obsidian vault name not configured');
  }

  // Build file path (folder/filename without .md extension for Obsidian)
  const fileWithoutExt = filename.replace(/\.md$/, '');
  const filePath = settings.obsidianFolder
    ? `${settings.obsidianFolder}/${fileWithoutExt}`
    : fileWithoutExt;

  console.log(`[SmartClipper] Saving to Obsidian vault "${vault}" at "${filePath}"`);

  // Use clipboard method (Obsidian 1.7.2+) for long content
  // Copy content to clipboard, then trigger URI with clipboard=true
  await navigator.clipboard.writeText(content);

  const uri = `obsidian://new?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(filePath)}&clipboard=true&overwrite=true`;

  // Open the URI - this will trigger Obsidian to create the file
  // We need to use chrome.tabs.create with a workaround since service workers can't use window.open
  await chrome.tabs.create({ url: uri, active: false }).then(tab => {
    // Close the tab after a short delay (Obsidian will have received the URI)
    setTimeout(() => chrome.tabs.remove(tab.id), 500);
  });
}

async function showStatusOverlay(tabId, title, message) {
  try {
    const settings = await getSettings();
    const overlaySeconds = Number.isFinite(settings.overlaySeconds) ? settings.overlaySeconds : 10;
    await chrome.tabs.sendMessage(tabId, {
      action: 'showClipOverlay',
      mode: 'notes',
      title,
      notes: message,
      overlaySeconds
    });
  } catch (e) {
    console.warn('[SmartClipper] Could not show status overlay:', e);
  }
}

// ============================================
// MAIN CLIP HANDLER
// ============================================

async function handleClip(tabId, mode = 'full', userNote = null, guidance = null, requestId = null, signal = null) {
  const settings = await getSettings();
  if (mode === 'notes' && !settings.apiKey) {
    throw new Error('Notes mode requires an API key. Open Settings to add your OpenRouter key.');
  }

  // Get content from content script
  let response;
  try {
    safeSendProgress(requestId, 'extracting', 'Extracting page...');
    response = await chrome.tabs.sendMessage(tabId, { action: 'clip' });
  } catch (e) {
    const msg = e?.message || String(e);
    if (msg.includes('Could not establish connection') || msg.includes('Receiving end does not exist')) {
      throw new Error('Cannot clip this page (content script not available on this URL).');
    }
    throw e;
  }

  if (!response.ok) {
    throw new Error(response.error || 'Failed to extract content');
  }

  let { content, url, title, handler, metadata, images } = response;
  images = images || [];
  const existingMetadata = { title, ...metadata };

  console.log(`[SmartClipper] Received from content script - handler: ${handler}, images: ${images.length}`);
  const host = getHostFromUrl(url);
  if (host) {
    setLastClipModeForHost(host, mode).catch(() => {});
  }

  const normalizedUrl = normalizeUrl(url);
  const duplicate = await findDuplicateClip(normalizedUrl);
  if (duplicate) {
    const savedAt = duplicate.savedAt ? ` (${duplicate.savedAt})` : '';
    safeSendProgress(requestId, 'duplicate', `Already clipped${savedAt}`);

    if (settings.showOverlay !== false) {
      const noteLines = [
        '**Already clipped.**',
        duplicate.savedAt ? `Saved: ${duplicate.savedAt}` : null,
        duplicate.filename ? `File: \`${duplicate.filename}\`` : null
      ].filter(Boolean);
      const note = noteLines.join('\n\n');

      try {
        await chrome.tabs.sendMessage(tabId, {
          action: 'showClipOverlay',
          mode: 'notes',
          title: 'Already clipped',
          filename: duplicate.filename || null,
          notes: note,
          overlaySeconds: Number.isFinite(settings.overlaySeconds) ? settings.overlaySeconds : 15
        });
      } catch (e) {
        console.warn('[SmartClipper] Could not show duplicate overlay:', e);
      }
    }

    setActionIcon(tabId, true);
    return {
      ok: true,
      duplicate: true,
      filename: duplicate.filename || null,
      savedAt: duplicate.savedAt || null
    };
  }

  let finalContent = content;
  let finalMetadata = existingMetadata;
  const allImages = Array.isArray(images) ? images : [];
  const modelImages = allImages.slice(0, MAX_MODEL_IMAGES);

  if (mode === 'notes' && settings.apiKey) {
    // Notes mode: Single LLM call for both notes AND metadata
    try {
      console.log('[SmartClipper] Processing content (notes + metadata in single call)...');
      safeSendProgress(requestId, 'processing', 'Generating notes...');
      if (modelImages.length > 0) {
        console.log(`[SmartClipper] Including ${modelImages.length} images for vision analysis`);
      }

      const result = await processContent(content, url, existingMetadata, settings, handler, modelImages, guidance, signal, requestId);
      finalContent = result.notes;
      finalMetadata = {
        title: result.title,
        author: result.author,
        published: result.published,
        type: result.type,
        summary: result.summary,
        tags: result.tags,
        slug: result.slug
      };
    } catch (e) {
      console.warn('[SmartClipper] Content processing failed, using raw content:', e);
      // Fallback: try metadata-only extraction
      if (settings.extractMetadata) {
        try {
          safeSendProgress(requestId, 'metadata', 'Generating metadata...');
          finalMetadata = await extractMetadataOnly(content, url, existingMetadata, settings, handler, guidance, signal, requestId);
        } catch (e2) {
          console.warn('[SmartClipper] Metadata extraction also failed:', e2);
        }
      }
    }
  } else {
    // Full mode: Just extract metadata (content stays as-is)
    if (settings.extractMetadata && settings.apiKey) {
      try {
        console.log('[SmartClipper] Extracting metadata only...');
        safeSendProgress(requestId, 'metadata', 'Generating metadata...');
        finalMetadata = await extractMetadataOnly(content, url, existingMetadata, settings, handler, guidance, signal, requestId);
      } catch (e) {
        console.warn('[SmartClipper] Metadata extraction failed:', e);
      }
    }
  }

  finalContent = appendImagesToContent(finalContent, allImages, mode);

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const shouldEditBeforeSave = mode === 'notes' && settings.showOverlay !== false;

  // Generate markdown
  const filename = generateFilename(finalMetadata);

  if (shouldEditBeforeSave) {
    safeSendProgress(requestId, 'draft', 'Draft ready (auto-save unless you interact)');

    let overlayShown = false;
    try {
      await chrome.tabs.sendMessage(tabId, {
        action: 'showClipOverlay',
        mode,
        title: finalMetadata.title,
        filename,
        notes: finalContent,
        overlaySeconds: Number.isFinite(settings.overlaySeconds) ? settings.overlaySeconds : 15,
        editable: true,
        autoSaveSeconds: 3,
        draft: {
          url,
          userNote,
          metadata: finalMetadata,
          requestId
        }
      });
      overlayShown = true;
    } catch (e) {
      console.warn('[SmartClipper] Could not show editable overlay; saving immediately:', e);
    }

    if (overlayShown) {
      return {
        ok: true,
        draft: true,
        filename,
        metadata: finalMetadata
      };
    }
  }

  const markdown = generateMarkdown(finalContent, finalMetadata, url, userNote);

  // Save (download or Obsidian URI)
  safeSendProgress(requestId, 'saving', 'Saving...');
  await saveFile(markdown, filename, settings);
  recordClip(normalizedUrl, {
    filename,
    savedAt: new Date().toISOString().split('T')[0],
    mode,
    title: finalMetadata.title || ''
  }).catch(() => {});
  setActionIcon(tabId, true);

  // In-page overlay (notes preview or saved confirmation)
  if (settings.showOverlay !== false) {
    try {
      await chrome.tabs.sendMessage(tabId, {
        action: 'showClipOverlay',
        mode,
        title: finalMetadata.title,
        filename,
        notes: finalContent,
        overlaySeconds: Number.isFinite(settings.overlaySeconds) ? settings.overlaySeconds : 15
      });
    } catch (e) {
      console.warn('[SmartClipper] Could not show overlay:', e);
    }
  }

  safeSendProgress(requestId, 'done', filename);

  return {
    ok: true,
    filename,
    metadata: finalMetadata
  };
}

// ============================================
// MESSAGE HANDLING
// ============================================

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'scheduleClip') {
    (async () => {
      const requestId = msg.requestId || null;
      if (!requestId) {
        throw new Error('Missing requestId');
      }

      const delayMs = Math.max(0, Math.min(10_000, Number(msg.delayMs) || 0));
      const mode = msg.mode || 'full';
      const note = msg.note || null;
      const guidance = msg.guidance || null;

      await setLastClipMode(mode);

      const existingTimeout = scheduledClips.get(requestId);
      if (existingTimeout) {
        clearTimeout(existingTimeout);
        scheduledClips.delete(requestId);
      }

      const controller = new AbortController();
      activeClipControllers.set(requestId, controller);

      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!tab?.id) {
        activeClipControllers.delete(requestId);
        throw new Error('No active tab found');
      }

      safeSendProgress(requestId, 'scheduled', `Auto-clip in ${Math.ceil(delayMs / 1000)}s`);

      const timeoutId = setTimeout(async () => {
        scheduledClips.delete(requestId);
        try {
          await handleClip(tab.id, mode, note, guidance, requestId, controller.signal);
        } catch (e) {
          console.error('[SmartClipper] Scheduled clip error:', e);
          if (e?.name !== 'AbortError') {
            safeSendProgress(requestId, 'error', e.message || String(e));
          }
        } finally {
          activeClipControllers.delete(requestId);
        }
      }, delayMs);

      scheduledClips.set(requestId, timeoutId);
      sendResponse({ ok: true });
    })().catch((e) => {
      console.error('[SmartClipper] scheduleClip error:', e);
      sendResponse({ ok: false, error: e.message });
    });

    return true;
  }

  if (msg.action === 'saveDraft') {
    (async () => {
      const settings = await getSettings();

      const senderTabId = sender?.tab?.id;
      const requestId = msg.requestId || null;
      const mode = msg.mode || 'notes';
      const filename = msg.filename || null;
      const url = msg.url || '';
      const userNote = msg.userNote || null;
      const metadata = msg.metadata || {};
      const notes = msg.notes || '';

      if (!filename) {
        throw new Error('Missing filename');
      }
      if (!url) {
        throw new Error('Missing url');
      }

      safeSendProgress(requestId, 'saving', 'Saving...');
      const markdown = generateMarkdown(notes, metadata, url, userNote);
      await saveFile(markdown, filename, settings);
      recordClip(url, {
        filename,
        savedAt: new Date().toISOString().split('T')[0],
        mode,
        title: metadata.title || ''
      }).catch(() => {});
      if (senderTabId) setActionIcon(senderTabId, true);
      safeSendProgress(requestId, 'done', filename);

      sendResponse({ ok: true, filename });
    })().catch((e) => {
      console.error('[SmartClipper] saveDraft error:', e);
      sendResponse({ ok: false, error: e.message });
    });

    return true;
  }

  if (msg.action === 'cancelClip') {
    const requestId = msg.requestId;
    const timeoutId = requestId ? scheduledClips.get(requestId) : null;
    if (timeoutId) {
      clearTimeout(timeoutId);
      scheduledClips.delete(requestId);
    }
    const controller = requestId ? activeClipControllers.get(requestId) : null;
    if (controller) {
      controller.abort();
      activeClipControllers.delete(requestId);
      sendResponse({ ok: true });
    } else {
      sendResponse({ ok: false, error: 'No active request' });
    }
    return true;
  }

  if (msg.action === 'testOpenRouter') {
    const apiKey = (msg.apiKey || '').trim();
    const model = (msg.model || '').trim() || 'google/gemini-3-flash-preview';
    if (!apiKey) {
      sendResponse({ ok: false, error: 'Missing API key' });
      return true;
    }

    const prompt = 'Return a JSON object with keys: title, author, published, type, summary, tags, slug.';
    callOpenRouter(prompt, apiKey, model, 'metadata', [], undefined)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));

    return true;
  }

  if (msg.action === 'clip') {
    // Get active tab and clip
    const mode = msg.mode || 'full';
    const note = msg.note || null;
    const guidance = msg.guidance || null;
    const requestId = msg.requestId || null;

    setLastClipMode(mode).catch(() => {});

    const controller = requestId ? new AbortController() : null;
    if (requestId && controller) {
      activeClipControllers.set(requestId, controller);
    }

    chrome.tabs.query({ active: true, currentWindow: true })
      .then(([tab]) => handleClip(tab.id, mode, note, guidance, requestId, controller?.signal))
      .then(result => sendResponse(result))
      .catch(e => {
        console.error('[SmartClipper] Clip error:', e);
        if (e?.name === 'AbortError') {
          sendResponse({ ok: false, error: 'Cancelled' });
          return;
        }
        sendResponse({ ok: false, error: e.message });
      })
      .finally(() => {
        if (requestId) activeClipControllers.delete(requestId);
      });

    return true; // Keep channel open for async response
  }

  if (msg.action === 'getSettings') {
    getSettings().then(sendResponse);
    return true;
  }

  if (msg.action === 'saveSettings') {
    saveSettings(msg.settings)
      .then(() => sendResponse({ ok: true }))
      .catch(e => sendResponse({ ok: false, error: e.message }));
    return true;
  }

  if (msg.action === 'getStatus') {
    chrome.tabs.query({ active: true, currentWindow: true })
      .then(([tab]) => chrome.tabs.sendMessage(tab.id, { action: 'getStatus' }))
      .then(sendResponse)
      .catch(e => sendResponse({ error: e.message }));
    return true;
  }
});

// ============================================
// ACTION CONTEXT MENU
// ============================================

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'clip-full',
      title: 'Clip Full (this page)',
      contexts: ['action']
    });
  });
  updateActiveTabIcon();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!info?.menuItemId || info.menuItemId !== 'clip-full') return;
  if (!tab?.id) return;

  handleClip(tab.id, 'full', null, null)
    .catch((e) => {
      console.error('[SmartClipper] Full clip via context menu failed:', e);
    });
});

chrome.action.onClicked.addListener((tab) => {
  if (!tab?.id) return;

  handleClip(tab.id, 'notes', null, null)
    .catch((e) => {
      console.error('[SmartClipper] Notes clip via action click failed:', e);
      showStatusOverlay(tab.id, 'Clip failed', `**Error:** ${e.message || e}`);
      if (String(e.message || e).includes('API key')) {
        chrome.runtime.openOptionsPage();
      }
    });
});

chrome.runtime.onStartup.addListener(() => {
  updateActiveTabIcon();
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.get(tabId).then(tab => setActionIconForTab(tabId, tab.url)).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    setActionIconForTab(tabId, changeInfo.url);
    return;
  }
  if (changeInfo.status === 'complete') {
    setActionIconForTab(tabId, tab.url);
  }
});

// ============================================
// KEYBOARD SHORTCUT HANDLING
// ============================================

chrome.commands.onCommand.addListener(async (command) => {
  console.log(`[SmartClipper] Command received: ${command}`);

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) {
      console.error('[SmartClipper] No active tab found');
      return;
    }

    let mode = 'notes';
    if (command === 'clip-full') {
      mode = 'full';
    }

    setLastClipMode(mode).catch(() => {});

    const result = await handleClip(tab.id, mode, null);
    console.log(`[SmartClipper] Keyboard clip complete:`, result.filename);
  } catch (e) {
    console.error('[SmartClipper] Keyboard clip error:', e);
  }
});

console.log('[SmartClipper] Background service worker loaded');
