// Hacker News handler

(function() {
  'use strict';

  if (!window.SmartClipper?.registerHandler) return;

  function match(url) {
    return url.includes('news.ycombinator.com/item');
  }

  function init() {
    console.log('[SmartClipper] Hacker News handler initialized');
  }

  function extract() {
    const elements = [];

    // Get post title and link
    const titleEl = document.querySelector('.titleline a');
    const title = titleEl?.innerText || '';
    const postUrl = titleEl?.href || '';
    if (titleEl) elements.push(titleEl);

    // Get post metadata from subtext
    const subtext = document.querySelector('.subtext');
    let author = '';
    let points = '';
    let timeAgo = '';

    if (subtext) {
      elements.push(subtext);
      author = subtext.querySelector('.hnuser')?.innerText || '';
      points = subtext.innerText.match(/(\d+) points?/)?.[1] || '0';
      timeAgo = subtext.querySelector('.age a')?.innerText || '';
    }

    // Get post text (for Ask HN, Show HN, etc.)
    const postTextEl = document.querySelector('.toptext');
    const postText = postTextEl?.innerText || '';
    if (postTextEl) elements.push(postTextEl);

    // Get all comments
    const comments = [];
    const commentEls = document.querySelectorAll('.comtr');

    commentEls.forEach(c => {
      elements.push(c);

      // Indent level: width of spacer image (0, 40, 80, etc.) / 40 = depth
      const indentImg = c.querySelector('.ind img');
      const indent = indentImg ? Math.floor(parseInt(indentImg.width) / 40) : 0;

      const user = c.querySelector('.hnuser')?.innerText || '[deleted]';
      const text = c.querySelector('.commtext')?.innerText || '';
      const age = c.querySelector('.age a')?.innerText || '';
      const id = c.id;

      if (text) {
        comments.push({ id, user, text, age, indent });
      }
    });

    // Build markdown content
    let content = `# ${title}\n\n`;
    content += `**${points} points** by **${author}** | ${timeAgo}\n`;

    if (postUrl && !postUrl.includes('news.ycombinator.com')) {
      content += `**Link:** ${postUrl}\n`;
    }
    content += '\n';

    if (postText) {
      content += postText + '\n\n';
    }

    if (comments.length > 0) {
      content += '---\n\n## Comments\n\n';

      comments.forEach(c => {
        // Use indent markers for threading
        const indentPrefix = c.indent > 0 ? '> '.repeat(c.indent) : '';
        content += `${indentPrefix}**${c.user}** (${c.age}):\n`;
        // Indent the comment text too
        const indentedText = c.text.split('\n').map(line => indentPrefix + line).join('\n');
        content += `${indentedText}\n\n`;
      });
    }

    return {
      content,
      elements,
      metadata: {
        title,
        author,
        points: parseInt(points) || 0,
        commentCount: comments.length,
        postUrl
      }
    };
  }

  window.SmartClipper.registerHandler('hackernews', {
    match,
    init,
    extract
  });
})();
