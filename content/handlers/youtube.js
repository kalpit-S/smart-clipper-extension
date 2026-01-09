// YouTube handler

(function() {
  'use strict';

  if (!window.SmartClipper?.registerHandler) return;

  let openTimeout = null;
  let buttonTimeout = null;
  let readyTimeout = null;

  function match(url) {
    return url.includes('youtube.com/watch');
  }

  function init() {
    console.log('[SmartClipper] YouTube handler initialized');

    if (openTimeout) clearTimeout(openTimeout);
    openTimeout = setTimeout(() => {
      openYouTubeTranscript();
    }, 2000); // Wait for page to settle
  }

  function cleanup() {
    if (openTimeout) {
      clearTimeout(openTimeout);
      openTimeout = null;
    }
    if (buttonTimeout) {
      clearTimeout(buttonTimeout);
      buttonTimeout = null;
    }
    if (readyTimeout) {
      clearTimeout(readyTimeout);
      readyTimeout = null;
    }
  }

  function openYouTubeTranscript() {
    // Check if transcript is already open
    const existingSegments = document.querySelectorAll('ytd-transcript-segment-renderer');
    if (existingSegments.length > 0) {
      console.log('[SmartClipper] YouTube transcript already open');
      return;
    }

    // Find and click the transcript button
    // First try the "...more" button to expand description which reveals transcript button
    const moreButton = document.querySelector('#expand');
    if (moreButton) {
      moreButton.click();
    }

    // Wait a bit then look for transcript button
    if (buttonTimeout) clearTimeout(buttonTimeout);
    buttonTimeout = setTimeout(() => {
      // Try multiple selectors for the transcript button
      const transcriptButton = document.querySelector('button[aria-label="Show transcript"]') ||
        document.querySelector('[aria-label="Show transcript"]') ||
        document.querySelector('ytd-video-description-transcript-section-renderer button');

      if (transcriptButton) {
        transcriptButton.click();
        console.log('[SmartClipper] Clicked transcript button');

        // Mark as ready after panel loads
        if (readyTimeout) clearTimeout(readyTimeout);
        readyTimeout = setTimeout(() => {
          const segments = document.querySelectorAll('ytd-transcript-segment-renderer');
          if (segments.length > 0) {
            console.log(`[SmartClipper] YouTube transcript loaded (${segments.length} segments)`);
          }
        }, 2000);
      } else {
        console.log('[SmartClipper] No transcript button found - video may not have captions');
      }
    }, 1000);
  }

  function extract() {
    const elements = [];
    let content = '';

    // Get video title
    const titleEl = document.querySelector('h1.ytd-video-primary-info-renderer, h1.ytd-watch-metadata, #title h1');
    const title = titleEl?.innerText || document.title.replace(' - YouTube', '');
    if (titleEl) elements.push(titleEl);

    // Get channel name
    const channelEl = document.querySelector('#channel-name a, ytd-channel-name a, #owner #channel-name');
    const channel = channelEl?.innerText || '';
    if (channelEl) elements.push(channelEl);

    // Get description
    const descEl = document.querySelector('#description-inner, ytd-text-inline-expander, #description');
    const description = descEl?.innerText || '';
    if (descEl) elements.push(descEl);

    // Get transcript from panel
    let transcript = '';
    const transcriptSegments = document.querySelectorAll('ytd-transcript-segment-renderer');

    if (transcriptSegments.length > 0) {
      // Parse segments with timestamps
      const segments = Array.from(transcriptSegments)
        .map(seg => {
          const timestampEl = seg.querySelector('.segment-timestamp');
          const timestamp = timestampEl?.textContent?.trim() || '0:00';
          const text = seg.querySelector('.segment-text')?.textContent?.trim() ||
            seg.innerText.replace(/^\d+:\d+\s*/, '').trim();
          // Normalize embedded newlines to spaces for cleaner flow
          return { timestamp, text: text.replace(/\n/g, ' ') };
        })
        .filter(s => s.text);

      // Skip translator/reviewer credits at the start (common pattern)
      if (segments.length > 0 && /^(Translator|Reviewer|Transcriber):/i.test(segments[0].text)) {
        segments.shift();
      }

      // Parse timestamp string to seconds (e.g., "1:23" -> 83, "1:02:30" -> 3750)
      function parseTimestamp(ts) {
        const parts = ts.split(':').map(Number);
        if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
        if (parts.length === 2) return parts[0] * 60 + parts[1];
        return 0;
      }

      // Build transcript with periodic timestamps (every ~30 seconds)
      const TIMESTAMP_INTERVAL = 30; // seconds
      let lastTimestampSeconds = -TIMESTAMP_INTERVAL; // Force first timestamp
      const parts = [];

      segments.forEach(seg => {
        const seconds = parseTimestamp(seg.timestamp);
        if (seconds - lastTimestampSeconds >= TIMESTAMP_INTERVAL) {
          parts.push(`\n\n[${seg.timestamp}] ${seg.text}`);
          lastTimestampSeconds = seconds;
        } else {
          parts.push(seg.text);
        }
      });

      transcript = parts.join(' ').trim();

      transcriptSegments.forEach(el => elements.push(el));
      console.log(`[SmartClipper] Extracted transcript: ${transcript.length} chars from ${transcriptSegments.length} segments`);
    }

    // Get top comments (first few visible, no need to scroll)
    const comments = [];
    const commentEls = document.querySelectorAll('ytd-comment-thread-renderer');
    const MAX_COMMENTS = 10;

    Array.from(commentEls).slice(0, MAX_COMMENTS).forEach(c => {
      const authorEl = c.querySelector('#author-text');
      const textEl = c.querySelector('#content-text');
      const likesEl = c.querySelector('#vote-count-middle');

      const author = authorEl?.textContent?.trim() || '';
      const text = textEl?.textContent?.trim() || '';
      const likes = likesEl?.textContent?.trim() || '';

      if (author && text) {
        comments.push({ author, text, likes });
        elements.push(c);
      }
    });

    if (comments.length > 0) {
      console.log(`[SmartClipper] Extracted ${comments.length} top comments`);
    }

    // Build content
    content = `# ${title}\n\n`;
    content += `**Channel:** ${channel}\n\n`;

    if (description) {
      content += `## Description\n\n${description}\n\n`;
    }

    if (transcript) {
      content += `## Transcript\n\n${transcript}\n\n`;
    } else {
      content += `*No transcript available for this video.*\n\n`;
    }

    if (comments.length > 0) {
      content += `## Top Comments\n\n`;
      comments.forEach(c => {
        const likesStr = c.likes ? ` (${c.likes} likes)` : '';
        content += `**${c.author}**${likesStr}: ${c.text}\n\n`;
      });
    }

    return {
      content,
      elements,
      metadata: {
        title,
        channel,
        commentCount: comments.length
      }
    };
  }

  window.SmartClipper.registerHandler('youtube', {
    match,
    init,
    extract,
    cleanup
  });
})();
