// Claude handler

(function() {
  'use strict';

  if (!window.SmartClipper?.registerHandler) return;

  function match(url) {
    return url.includes('claude.ai');
  }

  function init() {
    console.log('[SmartClipper] Claude handler initialized');
  }

  function extract() {
    const elements = [];
    const messages = [];

    // Find all message groups - each .group contains either a user or assistant message
    const groups = document.querySelectorAll('.group');

    groups.forEach(group => {
      // Check for user message
      const userMessageEl = group.querySelector('[data-testid="user-message"]');
      if (userMessageEl) {
        elements.push(group);
        const content = userMessageEl.innerText.trim();
        if (content) {
          messages.push({ role: 'user', content });
        }
        return;
      }

      // Check for Claude response
      // Structure: [data-is-streaming] contains .font-claude-response AND a sibling div > .standard-markdown
      const streamingContainer = group.querySelector('[data-is-streaming]');
      if (streamingContainer) {
        // The actual response is in a sibling .standard-markdown, NOT inside .font-claude-response
        // Look for .standard-markdown that's a direct child of a div sibling
        const markdownEl = streamingContainer.querySelector(':scope > div > .standard-markdown');

        if (markdownEl) {
          elements.push(group);
          const content = markdownEl.innerText.trim();
          if (content) {
            messages.push({ role: 'assistant', content });
          }
        }
      }
    });

    // Fallback: if no groups found, try direct selectors
    if (messages.length === 0) {
      // Get all user messages
      document.querySelectorAll('[data-testid="user-message"]').forEach(el => {
        elements.push(el);
        messages.push({ role: 'user', content: el.innerText.trim() });
      });

      // Get all Claude responses - the .standard-markdown siblings after .font-claude-response
      document.querySelectorAll('.font-claude-response').forEach(el => {
        // Find the actual response text - it's usually a sibling .standard-markdown
        const parent = el.closest('[data-is-streaming]') || el.parentElement;
        const markdownEl = parent?.querySelector(':scope > div > .standard-markdown');
        if (markdownEl) {
          elements.push(parent);
          messages.push({ role: 'assistant', content: markdownEl.innerText.trim() });
        }
      });
    }

    // Format as markdown conversation
    let markdown = '';
    messages.forEach(msg => {
      const roleName = msg.role === 'user' ? 'User' : 'Claude';
      markdown += `**${roleName}**\n\n${msg.content}\n\n---\n\n`;
    });

    // Get title from page
    const pageTitle = document.title.replace(' - Claude', '').replace('Claude', '').trim();
    const firstUserMsg = messages.find(m => m.role === 'user');
    const title = pageTitle || (firstUserMsg?.content.slice(0, 50) + '...') || 'Claude Conversation';

    return {
      content: markdown.trim(),
      elements,
      metadata: {
        title,
        author: 'Claude',
        messageCount: messages.length
      }
    };
  }

  window.SmartClipper.registerHandler('claude', {
    match,
    init,
    extract
  });
})();
