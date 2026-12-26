/*
 * Message lookup. Falls back to the key when the extension context is gone
 * (for example after the extension was reloaded while the page stayed open).
 */
(() => {
  'use strict';
  const Y = (globalThis.__yohaku ||= {});

  Y.t = (key, substitutions) => {
    try {
      return globalThis.chrome?.i18n?.getMessage(key, substitutions) || key;
    } catch {
      return key;
    }
  };
})();
