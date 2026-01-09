// Gemini handler

(function() {
  'use strict';

  if (!window.SmartClipper?.registerHandler) return;

  function match(url) {
    return url.includes('gemini.google.com');
  }

  function init() {
    console.log('[SmartClipper] Gemini handler initialized');
  }

  function extract() {
    const elements = [];
    const messages = [];

    // Each conversation turn is in a .conversation-container
    const containers = document.querySelectorAll('.conversation-container');

    containers.forEach(container => {
      elements.push(container);

      // User prompt is in .query-text-line
      const userEl = container.querySelector('.query-text-line');
      const userText = userEl?.innerText?.trim() || '';

      // Response is the rest of the container text minus user prompt and UI elements
      let responseText = '';
      const allText = container.innerText || '';

      if (userText) {
        // Remove user text and clean up UI elements
        responseText = allText
          .replace(userText, '')
          .replace(/Copy prompt|Edit|Show code|Listen|Analysis|Query successful|Redo|Copy|Show more options/g, '')
          .trim();
      }

      if (userText) {
        messages.push({ role: 'user', content: userText });
      }
      if (responseText) {
        messages.push({ role: 'assistant', content: responseText });
      }
    });

    // Format as markdown conversation
    let markdown = '';
    messages.forEach(msg => {
      const roleName = msg.role === 'user' ? 'User' : 'Gemini';
      markdown += `**${roleName}**\n\n${msg.content}\n\n---\n\n`;
    });

    // Get title from page or first user message
    const pageTitle = document.title.replace('Google Gemini', '').trim();
    const firstUserMsg = messages.find(m => m.role === 'user');
    const title = pageTitle || (firstUserMsg?.content.slice(0, 50) + '...') || 'Gemini Conversation';

    return {
      content: markdown.trim(),
      elements,
      metadata: {
        title,
        author: 'Gemini',
        messageCount: messages.length
      }
    };
  }

  window.SmartClipper.registerHandler('gemini', {
    match,
    init,
    extract
  });
})();
