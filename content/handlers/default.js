// Default handler (Mozilla Readability)

(function() {
  'use strict';

  if (!window.SmartClipper?.registerHandler) return;

  function match() {
    return true;
  }

  function init() {}

  function extract() {
    const elements = [];
    let content = '';
    let title = '';
    let author = '';
    let published = null;

    // Use Mozilla Readability if available
    if (typeof Readability !== 'undefined') {
      try {
        // Clone document since Readability modifies it
        const documentClone = document.cloneNode(true);
        const reader = new Readability(documentClone);
        const article = reader.parse();

        if (article) {
          console.log('[SmartClipper] Readability extracted article:', article.title);
          content = article.textContent || '';
          title = article.title || '';
          author = article.byline || '';

          // Try to get published date from original document
          const dateEl = document.querySelector('time[datetime], [itemprop="datePublished"], meta[property="article:published_time"]');
          if (dateEl) {
            const dateStr = dateEl.getAttribute('datetime') || dateEl.getAttribute('content') || dateEl.innerText;
            if (dateStr) {
              try {
                published = new Date(dateStr).toISOString().split('T')[0];
              } catch (e) {}
            }
          }

          // Find the article element for highlighting
          const articleEl = document.querySelector('article, [role="article"], main');
          if (articleEl) elements.push(articleEl);

          return {
            content,
            elements,
            metadata: { title, author, published }
          };
        }
      } catch (e) {
        console.warn('[SmartClipper] Readability failed, falling back:', e);
      }
    }

    // Fallback if Readability not available or failed
    console.log('[SmartClipper] Using fallback extraction');
    const articleEl = document.querySelector('article, [role="article"], .post-content, .entry-content, .article-content, main');

    if (articleEl) {
      elements.push(articleEl);
      content = articleEl.innerText;
    } else {
      const textEls = document.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li, blockquote');
      const visibleEls = Array.from(textEls).filter(el => {
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.height > 0 &&
          style.display !== 'none' &&
          style.visibility !== 'hidden' &&
          el.innerText.trim().length > 0;
      });

      visibleEls.forEach(el => elements.push(el));
      content = visibleEls.map(el => el.innerText).join('\n\n');
    }

    title = document.querySelector('h1')?.innerText ||
      document.querySelector('title')?.innerText ||
      'Untitled';

    const authorEl = document.querySelector('[rel="author"], .author, .byline, [itemprop="author"]');
    author = authorEl?.innerText || '';

    const dateEl = document.querySelector('time, [datetime], .date, .published, [itemprop="datePublished"]');
    const dateStr = dateEl?.getAttribute('datetime') || dateEl?.innerText || '';
    if (dateStr) {
      try {
        published = new Date(dateStr).toISOString().split('T')[0];
      } catch (e) {}
    }

    return {
      content,
      elements,
      metadata: { title, author, published }
    };
  }

  window.SmartClipper.registerHandler('default', {
    match,
    init,
    extract
  });
})();
