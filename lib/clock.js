'use strict';
/* Hodiny aplikace – umožňují vytvořit ukázková data s historickými časy. */
let fixed = null;
module.exports = {
  now: () => (fixed != null ? fixed : Date.now()),
  iso: () => new Date(fixed != null ? fixed : Date.now()).toISOString(),
  set: (ms) => { fixed = ms; },
  reset: () => { fixed = null; }
};
