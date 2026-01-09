// Reddit handler

(function() {
  'use strict';

  if (!window.SmartClipper?.registerHandler) return;

  let redditCache = new Map();
  let observer = null;

  function match(url) {
    return url.includes('reddit.com/') && url.includes('/comments/');
  }

  function init() {
    console.log('[SmartClipper] Reddit handler initialized');
    redditCache.clear();

    if (observer) {
      observer.disconnect();
      observer = null;
    }

    // Initial scan
    scanRedditComments();

    // Watch for new comments loading
    observer = new MutationObserver(() => {
      scanRedditComments();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  function cleanup() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    redditCache.clear();
  }

  function scanRedditComments() {
    // Reddit's structure varies between old/new reddit
    // New Reddit
    const comments = document.querySelectorAll('shreddit-comment, [data-testid="comment"]');

    comments.forEach((comment, idx) => {
      const id = comment.id || `comment-${idx}`;
      if (redditCache.has(id)) return;

      const authorEl = comment.querySelector('[data-testid="comment_author_link"], .author');
      const bodyEl = comment.querySelector('[data-testid="comment"] p, .md');

      if (bodyEl?.innerText) {
        redditCache.set(id, {
          author: authorEl?.innerText || 'Unknown',
          text: bodyEl.innerText,
          element: comment
        });
      }
    });
  }

  function extract() {
    scanRedditComments();

    const elements = [];

    // Get post title - new Reddit uses h1 with slot="title" or id starting with "post-title"
    const titleEl = document.querySelector('h1[slot="title"], h1[id^="post-title"], [data-testid="post-title"], h1');
    const title = titleEl?.innerText?.trim() || '';
    if (titleEl) elements.push(titleEl);

    // Get post body - new Reddit uses shreddit-post-text-body with .md inside
    const postBodyEl = document.querySelector('shreddit-post-text-body .md, [data-testid="post-content"], .post-content, .selftext');
    const postBody = postBodyEl?.innerText?.trim() || '';
    if (postBodyEl) elements.push(postBodyEl);

    // Get subreddit - new Reddit has it in shreddit-post attribute or subreddit-prefixed-name
    const shredditPost = document.querySelector('shreddit-post');
    let subreddit = shredditPost?.getAttribute('subreddit-prefixed-name') || '';
    if (!subreddit) {
      const subredditEl = document.querySelector('[data-testid="subreddit-name"], .subreddit-name a, .subreddit');
      subreddit = subredditEl?.innerText?.trim() || '';
    }

    // Get author - new Reddit has it in shreddit-post attribute
    let author = shredditPost?.getAttribute('author') || '';
    if (!author) {
      const authorEl = document.querySelector('[data-testid="post_author_link"], .author-name');
      author = authorEl?.innerText?.trim() || '';
    }

    let content = `# ${title}\n\n`;
    content += `**Subreddit:** ${subreddit} | **Author:** u/${author}\n\n`;

    if (postBody) {
      content += postBody + '\n\n';
    }

    // Add cached comments
    const comments = Array.from(redditCache.values());
    if (comments.length > 0) {
      content += '---\n\n## Comments\n\n';
      comments.forEach(c => {
        elements.push(c.element);
        content += `**${c.author}:**\n${c.text}\n\n`;
      });
    }

    return {
      content,
      elements,
      metadata: {
        title,
        subreddit,
        author,
        commentCount: comments.length
      }
    };
  }

  function getCacheSize() {
    return redditCache.size;
  }

  window.SmartClipper.registerHandler('reddit', {
    match,
    init,
    extract,
    cleanup,
    getCacheSize
  });
})();
