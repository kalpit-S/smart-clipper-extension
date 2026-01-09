// Smart Clipper - Handler Registry
// Loaded before handler files.

(function() {
  'use strict';

  if (window.SmartClipper && window.SmartClipper.registerHandler) return;

  const handlers = [];

  window.SmartClipper = {
    handlers,
    registerHandler: (name, handler) => {
      if (!name || !handler) return;
      handlers.push({ name, ...handler });
    }
  };
})();
