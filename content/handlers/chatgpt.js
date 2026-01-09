// ChatGPT handler

(function() {
  'use strict';

  if (!window.SmartClipper?.registerHandler) return;

  function match(url) {
    return url.includes('chatgpt.com') || url.includes('chat.openai.com');
  }

  function init() {
    console.log('[SmartClipper] ChatGPT handler initialized');
  }

  function extract() {
    const elements = [];
    const messages = [];

    // Find all conversation turns
    const turns = document.querySelectorAll('article[data-testid^="conversation-turn-"]');

    turns.forEach(turn => {
      elements.push(turn);

      const messageBlock = turn.querySelector('[data-message-author-role]');
      if (!messageBlock) return;

      const role = messageBlock.getAttribute('data-message-author-role');
      let content = '';
      let model = null;

      if (role === 'user') {
        // User text is in .whitespace-pre-wrap
        const textEl = messageBlock.querySelector('.whitespace-pre-wrap');
        if (textEl) content = textEl.innerText.trim();
      } else if (role === 'assistant') {
        // Assistant text is in .markdown
        const textEl = messageBlock.querySelector('.markdown');
        if (textEl) content = textEl.innerText.trim();
        // Get model slug
        model = messageBlock.getAttribute('data-message-model-slug');
      }

      if (content) {
        messages.push({ role, content, model });
      }
    });

    // Format as markdown conversation
    let markdown = '';
    messages.forEach(msg => {
      const roleName = msg.role === 'user' ? 'User' : 'ChatGPT';
      const modelInfo = msg.model ? ` (${msg.model})` : '';
      markdown += `**${roleName}${modelInfo}**\n\n${msg.content}\n\n---\n\n`;
    });

    // Get title from page or first user message
    const pageTitle = document.title.replace(' | ChatGPT', '').replace('ChatGPT - ', '').trim();
    const firstUserMsg = messages.find(m => m.role === 'user');
    const title = pageTitle || (firstUserMsg?.content.slice(0, 50) + '...') || 'ChatGPT Conversation';

    // Get model from first assistant message
    const firstAssistant = messages.find(m => m.role === 'assistant');
    const model = firstAssistant?.model || 'ChatGPT';

    return {
      content: markdown.trim(),
      elements,
      metadata: {
        title,
        author: model,
        messageCount: messages.length
      }
    };
  }

  window.SmartClipper.registerHandler('chatgpt', {
    match,
    init,
    extract
  });
})();
