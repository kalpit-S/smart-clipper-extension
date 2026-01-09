// Twitter/X handler

(function() {
  'use strict';

  if (!window.SmartClipper?.registerHandler) return;

  const cache = new Map();
  let observer = null;
  let scanTimeout = null;
  let autoExpandTimeout = null;
  let lastScrollY = 0;
  let currentTweetUrl = null;
  let discoverMoreYPosition = null;
  let urlWatchInterval = null;

  function match(url) {
    return (url.includes('twitter.com/') || url.includes('x.com/')) && url.includes('/status/');
  }

  function init() {
    console.log('[SmartClipper] Twitter handler initialized');
    cache.clear();
    discoverMoreYPosition = null;
    currentTweetUrl = window.location.href;

    // Watch for URL changes (Twitter is SPA, navigation doesn't reload page)
    urlWatchInterval = setInterval(() => {
      const newUrl = window.location.href;
      if (newUrl !== currentTweetUrl) {
        // Extract status IDs to check if it's actually a different tweet
        const oldId = currentTweetUrl?.match(/\/status\/(\d+)/)?.[1];
        const newId = newUrl.match(/\/status\/(\d+)/)?.[1];

        if (oldId !== newId) {
          console.log(`[SmartClipper] Tweet changed: ${oldId} → ${newId}, clearing cache`);
          cache.clear();
          discoverMoreYPosition = null;
        }
        currentTweetUrl = newUrl;
      }
    }, 500);

    // Initial scan after page settles
    setTimeout(() => {
      scanTwitterTweets();
      autoExpandTweets();
    }, 1000);

    // Throttled mutation observer - only scan when DOM actually changes meaningfully
    observer = new MutationObserver(() => {
      // Throttle: max once per 500ms
      if (scanTimeout) return;
      scanTimeout = setTimeout(() => {
        scanTimeout = null;
        scanTwitterTweets();
        autoExpandTweets();
      }, 500);
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });

    // Also scan on scroll (for lazy-loaded content)
    window.addEventListener('scroll', onScroll, { passive: true });
  }

  function cleanup() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (scanTimeout) {
      clearTimeout(scanTimeout);
      scanTimeout = null;
    }
    if (autoExpandTimeout) {
      clearTimeout(autoExpandTimeout);
      autoExpandTimeout = null;
    }
    if (urlWatchInterval) {
      clearInterval(urlWatchInterval);
      urlWatchInterval = null;
    }
    window.removeEventListener('scroll', onScroll);
    cache.clear();
  }

  function onScroll() {
    const scrollY = window.scrollY;
    // Only scan if scrolled more than 200px since last scan
    if (Math.abs(scrollY - lastScrollY) > 200) {
      lastScrollY = scrollY;
      if (!scanTimeout) {
        scanTimeout = setTimeout(() => {
          scanTimeout = null;
          scanTwitterTweets();
          autoExpandTweets();
        }, 300);
      }
    }
  }

  // Auto-click "Show more" buttons to reveal full tweet text
  function autoExpandTweets() {
    // Debounce to avoid rapid clicking during page load
    if (autoExpandTimeout) clearTimeout(autoExpandTimeout);
    autoExpandTimeout = setTimeout(() => {
      // Be strict here. Overly broad selectors can click unrelated "Show more" UI on X.
      // This data-testid is specific to expanding truncated tweet text.
      const candidates = Array.from(
        document.querySelectorAll('article[data-testid="tweet"] [data-testid="tweet-text-show-more-link"]')
      );

      candidates.forEach(btn => {
        if (btn.dataset.autoExpanded) return;

        const text = btn.textContent?.trim().toLowerCase() || '';

        // Must be exactly or nearly "show more" (not containing other text)
        const isShowMoreText = text === 'show more' || text === 'ver más' || text === 'mostrar más';
        if (!isShowMoreText) return;

        const isInsideTweet = btn.closest('article[data-testid="tweet"]');
        if (!isInsideTweet) return;

        // Must be inside the tweet text body (not "show more replies", etc).
        const inTweetText = btn.closest('[data-testid="tweetText"], [data-testid="longformRichTextComponent"]');
        if (!inTweetText) return;

        // Must be visible/clickable.
        if (btn.offsetParent === null) return;

        // Don't click links that navigate
        if (btn.tagName === 'A' && btn.href && btn.href.includes('/status/')) {
          return;
        }

        btn.dataset.autoExpanded = 'true';
        try {
          btn.click();
        } catch {
          const evt = new MouseEvent('click', { bubbles: true, cancelable: true, view: window });
          btn.dispatchEvent(evt);
        }
        console.log('[SmartClipper] Auto-expanded truncated tweet');
      });
    }, 500); // Wait 500ms for page to settle
  }

  function extractTweetData(article) {
    // Get tweet ID from status link
    const statusLink = article.querySelector('a[href*="/status/"]');
    const tweetId = statusLink?.href?.match(/\/status\/(\d+)/)?.[1];

    if (!tweetId) return null;

    // Get author info
    const userNameEl = article.querySelector('[data-testid="User-Name"]');
    const nameText = userNameEl?.textContent || '';
    // Format: "Display Name@handle·timestamp" or similar
    const displayName = nameText.split('@')[0]?.trim() || 'Unknown';
    const handleMatch = nameText.match(/@(\w+)/);
    const handle = handleMatch ? '@' + handleMatch[1] : '';

    // Get tweet text - check for longform article first
    let text = '';
    const longformEl = article.querySelector('[data-testid="longformRichTextComponent"]');
    if (longformEl) {
      // Longform article - extract all paragraph blocks
      const blocks = longformEl.querySelectorAll('[data-block="true"]');
      text = Array.from(blocks)
        .map(block => block.innerText?.trim())
        .filter(t => t)
        .join('\n\n');
    } else {
      // Regular tweet text
      const tweetTextEl = article.querySelector('[data-testid="tweetText"]');
      text = tweetTextEl?.innerText || '';
    }

    // Get timestamp
    const timeEl = article.querySelector('time');
    const timestamp = timeEl?.getAttribute('datetime') || '';
    const timestampDisplay = timeEl?.textContent || '';

    // Check if main tweet (tabindex="-1") vs reply (tabindex="0")
    const isMainTweet = article.getAttribute('tabindex') === '-1';

    // Get engagement metrics
    const engagementEl = article.querySelector('[role="group"]');
    const engagement = engagementEl?.getAttribute('aria-label') || '';

    // Get media - keep full URLs for LLM vision, ensure format param exists
    const images = Array.from(article.querySelectorAll('[data-testid="tweetPhoto"] img'))
      .map(img => {
        let src = img.src;
        if (!src) return null;
        // Twitter images need format param - add if missing
        if (src.includes('pbs.twimg.com') && !src.includes('format=')) {
          src = src.split('?')[0] + '?format=jpg&name=large';
        }
        return src;
      })
      .filter(src => src && !src.includes('emoji'));

    // Video detection
    const hasVideo = !!article.querySelector('[data-testid="videoPlayer"]');
    const videoEl = article.querySelector('[data-testid="videoPlayer"] video');
    const videoThumbnail = videoEl?.poster?.split('?')[0] || null;

    // Quote tweet detection - check for multiple User-Name elements
    let quoteTweet = null;
    const hasQuote = article.querySelectorAll('[data-testid="User-Name"]').length > 1;
    if (hasQuote) {
      // Find the quote container (div[role="link"] with tweet content)
      const quotedContainer = Array.from(article.querySelectorAll('div[role="link"]')).find(el =>
        el.querySelector('[data-testid="User-Name"]') &&
        el.querySelector('[data-testid="tweetText"]')
      );
      if (quotedContainer) {
        quoteTweet = {
          text: quotedContainer.querySelector('[data-testid="tweetText"]')?.innerText || '',
          author: quotedContainer.querySelector('[data-testid="User-Name"]')?.textContent?.split('@')[0]?.trim() || ''
        };
      }
    }

    // Link card (URL preview)
    let linkCard = null;
    const cardEl = article.querySelector('[data-testid="card.wrapper"]');
    if (cardEl) {
      linkCard = {
        text: cardEl.textContent?.trim() || '',
        url: cardEl.querySelector('a')?.href || ''
      };
    }

    return {
      id: tweetId,
      displayName,
      handle,
      text,
      timestamp,
      timestampDisplay,
      isMainTweet,
      engagement,
      images,
      hasVideo,
      videoThumbnail,
      quoteTweet,
      linkCard,
      url: statusLink?.href,
      element: article
    };
  }

  function scanTwitterTweets() {
    // Use cell-based approach for reliable "Discover more" filtering
    const timeline = document.querySelector('[aria-label="Timeline: Conversation"]');

    if (!timeline) {
      // Fallback for non-conversation pages (e.g., single tweet without replies)
      const articles = document.querySelectorAll('article[data-testid="tweet"]');
      let cachedCount = 0;
      articles.forEach(article => {
        const tweetData = extractTweetData(article);
        if (!tweetData || cache.has(tweetData.id)) return;
        cache.set(tweetData.id, tweetData);
        cachedCount++;
      });
      if (cachedCount > 0) {
        console.log(`[SmartClipper] Cached ${cachedCount} new tweets (total: ${cache.size})`);
      }
      return;
    }

    const cells = Array.from(timeline.querySelectorAll('[data-testid="cellInnerDiv"]'));

    // Look for "Discover more" divider and remember its Y position
    let foundNewDiscoverMore = false;
    cells.forEach(cell => {
      if (cell.textContent.includes('Discover more') &&
          cell.textContent.includes('Sourced from across X')) {
        const rect = cell.getBoundingClientRect();
        // Use absolute position (relative to document, not viewport)
        const absoluteY = rect.top + window.scrollY;
        if (discoverMoreYPosition === null || absoluteY < discoverMoreYPosition) {
          discoverMoreYPosition = absoluteY;
          foundNewDiscoverMore = true;
          console.log(`[SmartClipper] Found "Discover more" at Y=${absoluteY}`);
        }
      }
    });

    // If we just found "Discover more", purge any tweets we already cached that are below it
    if (foundNewDiscoverMore) {
      const toRemove = [];
      cache.forEach((tweet, id) => {
        if (tweet.element && document.contains(tweet.element)) {
          const rect = tweet.element.getBoundingClientRect();
          const absoluteY = rect.top + window.scrollY;
          if (absoluteY > discoverMoreYPosition) {
            toRemove.push(id);
          }
        }
      });
      toRemove.forEach(id => {
        cache.delete(id);
        console.log('[SmartClipper] Removed "Discover more" tweet from cache');
      });
    }

    // Collect only tweets ABOVE the "Discover more" Y position
    let cachedCount = 0;
    cells.forEach(cell => {
      const article = cell.querySelector('article[data-testid="tweet"]');
      if (!article) return;

      // Check if this tweet is below "Discover more"
      if (discoverMoreYPosition !== null) {
        const rect = article.getBoundingClientRect();
        const absoluteY = rect.top + window.scrollY;
        if (absoluteY > discoverMoreYPosition) {
          return; // Skip tweets below "Discover more"
        }
      }

      const tweetData = extractTweetData(article);
      if (!tweetData || cache.has(tweetData.id)) return;

      cache.set(tweetData.id, tweetData);
      cachedCount++;
    });

    if (cachedCount > 0) {
      console.log(`[SmartClipper] Cached ${cachedCount} new tweets (total: ${cache.size})`);
    }
  }

  function extract() {
    // Final scan before extraction
    scanTwitterTweets();

    const tweets = Array.from(cache.values());

    // Separate main tweet from replies
    const mainTweet = tweets.find(t => t.isMainTweet) || tweets[0];
    const replies = tweets.filter(t => t.id !== mainTweet?.id);

    // Sort replies by their position if elements exist, otherwise by cache order
    replies.sort((a, b) => {
      if (a.element && b.element && document.contains(a.element) && document.contains(b.element)) {
        return a.element.getBoundingClientRect().top - b.element.getBoundingClientRect().top;
      }
      return 0;
    });

    const elements = tweets
      .map(t => t.element)
      .filter(el => el && document.contains(el));

    // Build content
    let content = '';

    if (mainTweet) {
      content += `**${mainTweet.displayName}** ${mainTweet.handle}\n`;
      if (mainTweet.timestampDisplay) {
        content += `*${mainTweet.timestampDisplay}*\n`;
      }
      content += '\n' + mainTweet.text + '\n';

      // Add images
      if (mainTweet.images.length > 0) {
        content += '\n';
        mainTweet.images.forEach(src => {
          content += `![](${src})\n`;
        });
      }

      // Add video thumbnail if no images but has video
      if (mainTweet.hasVideo && mainTweet.videoThumbnail && mainTweet.images.length === 0) {
        content += `\n![Video thumbnail](${mainTweet.videoThumbnail})\n`;
        content += `*(Video)*\n`;
      } else if (mainTweet.hasVideo) {
        content += `\n*(Contains video)*\n`;
      }

      // Add quote tweet
      if (mainTweet.quoteTweet) {
        content += `\n> **${mainTweet.quoteTweet.author}**: ${mainTweet.quoteTweet.text}\n`;
      }

      // Add link card
      if (mainTweet.linkCard?.url) {
        content += `\n[${mainTweet.linkCard.text || 'Link'}](${mainTweet.linkCard.url})\n`;
      }

      if (mainTweet.engagement) {
        content += `\n*${mainTweet.engagement}*\n`;
      }
    }

    if (replies.length > 0) {
      content += '\n---\n\n## Replies\n\n';
      replies.forEach(tweet => {
        content += `**${tweet.displayName}** ${tweet.handle}`;
        if (tweet.timestampDisplay) {
          content += ` · ${tweet.timestampDisplay}`;
        }
        content += '\n\n' + tweet.text + '\n';

        if (tweet.images.length > 0) {
          tweet.images.forEach(src => {
            content += `![](${src})\n`;
          });
        }

        if (tweet.hasVideo && tweet.videoThumbnail && tweet.images.length === 0) {
          content += `![Video](${tweet.videoThumbnail})\n`;
        }

        if (tweet.quoteTweet) {
          content += `\n> **${tweet.quoteTweet.author}**: ${tweet.quoteTweet.text}\n`;
        }

        if (tweet.linkCard?.url) {
          content += `[${tweet.linkCard.text || 'Link'}](${tweet.linkCard.url})\n`;
        }

        content += '\n';
      });
    }

    // Collect all image URLs for LLM vision analysis
    const allImages = [];
    if (mainTweet?.images && mainTweet.images.length > 0) {
      console.log(`[SmartClipper] Main tweet has ${mainTweet.images.length} images:`, mainTweet.images);
      allImages.push(...mainTweet.images);
    }
    replies.forEach(tweet => {
      if (tweet.images && tweet.images.length > 0) {
        console.log(`[SmartClipper] Reply has ${tweet.images.length} images`);
        allImages.push(...tweet.images);
      }
    });
    console.log(`[SmartClipper] Total images collected: ${allImages.length}`);

    // Extract published date from main tweet timestamp (ISO format -> YYYY-MM-DD)
    let published = null;
    if (mainTweet?.timestamp) {
      try {
        published = mainTweet.timestamp.split('T')[0]; // "2026-01-03T18:56:39.000Z" -> "2026-01-03"
      } catch (e) {
        console.warn('[SmartClipper] Could not parse timestamp:', mainTweet.timestamp);
      }
    }

    return {
      content,
      elements,
      images: allImages,
      metadata: {
        author: mainTweet?.displayName || '',
        handle: mainTweet?.handle || '',
        tweetCount: tweets.length,
        url: mainTweet?.url,
        published
      }
    };
  }

  function getCacheSize() {
    return cache.size;
  }

  window.SmartClipper.registerHandler('twitter', {
    match,
    init,
    extract,
    cleanup,
    getCacheSize
  });
})();
