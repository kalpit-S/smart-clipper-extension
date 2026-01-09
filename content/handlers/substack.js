// Substack handler

(function() {
  'use strict';

  if (!window.SmartClipper?.registerHandler) return;

  function match(url) {
    return url.includes('substack.com') ||
      document.querySelector('meta[name="generator"][content*="Substack"]') !== null ||
      document.querySelector('.body.markup') !== null;
  }

  function init() {
    console.log('[SmartClipper] Substack handler initialized');
  }

  function extract() {
    const elements = [];

    // Get title
    const titleEl = document.querySelector('h1.post-title') ||
      document.querySelector('article h1') ||
      document.querySelector('h1[class*="post"]');
    const title = titleEl?.innerText?.trim() || '';
    if (titleEl) elements.push(titleEl);

    // Get subtitle
    const subtitleEl = document.querySelector('h3.subtitle, .subtitle');
    const subtitle = subtitleEl?.innerText?.trim() || '';
    if (subtitleEl) elements.push(subtitleEl);

    // Get author from meta tag (most reliable)
    const authorMeta = document.querySelector('meta[name="author"]');
    const author = authorMeta?.content || '';

    // Get published date from meta, time element, or parse from header
    const publishedMeta = document.querySelector('meta[property="article:published_time"]');
    const timeEl = document.querySelector('time[datetime]');
    let published = null;
    if (publishedMeta?.content) {
      try {
        published = publishedMeta.content.split('T')[0];
      } catch (e) {}
    } else if (timeEl?.getAttribute('datetime')) {
      try {
        published = timeEl.getAttribute('datetime').split('T')[0];
      } catch (e) {}
    }

    // Get publication name
    const publicationEl = document.querySelector('.publication-name') ||
      document.querySelector('.navbar-title a');
    const publication = publicationEl?.innerText?.trim() || '';

    // Get body content
    const bodyEl = document.querySelector('.body.markup') ||
      document.querySelector('.available-content') ||
      document.querySelector('article .body');

    let bodyContent = '';
    if (bodyEl) {
      elements.push(bodyEl);
      // Get text content, preserving some structure
      bodyContent = bodyEl.innerText?.trim() || '';
    }

    // Check for paywall
    const hasPaywall = !!document.querySelector('.paywall, .paywall-title, .paywall-content');

    // Build markdown content
    let content = `# ${title}\n\n`;

    if (subtitle) {
      content += `*${subtitle}*\n\n`;
    }

    content += `**Author:** ${author}\n`;
    if (publication && publication !== author) {
      content += `**Publication:** ${publication}\n`;
    }
    if (published) {
      content += `**Published:** ${published}\n`;
    }
    content += '\n---\n\n';

    if (hasPaywall) {
      content += '*Note: This article may be behind a paywall. Content below may be partial.*\n\n';
    }

    content += bodyContent;

    return {
      content,
      elements,
      metadata: {
        title,
        subtitle,
        author,
        publication,
        published,
        hasPaywall
      }
    };
  }

  window.SmartClipper.registerHandler('substack', {
    match,
    init,
    extract
  });
})();
