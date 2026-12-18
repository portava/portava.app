'use strict';
/* Network audit (setupFiles): records and refuses every real fetch / XMLHttpRequest attempt. */
const fs = require('node:fs');
const OUT = process.env.JOURNEY_NET_OUT;
const note = (kind, url) => { if (OUT) fs.appendFileSync(OUT, JSON.stringify({ kind, url: String(url), test: process.env.JEST_WORKER_ID ? undefined : undefined, at: Date.now() }) + '\n'); };
globalThis.fetch = function guardedFetch(url) { note('fetch', url && url.url ? url.url : url); return Promise.reject(new TypeError('network disabled in the lab')); };
if (typeof globalThis.XMLHttpRequest === 'function') {
  const open = globalThis.XMLHttpRequest.prototype.open;
  globalThis.XMLHttpRequest.prototype.open = function guardedOpen(method, url) { note('xhr', url); return open.apply(this, arguments); };
  globalThis.XMLHttpRequest.prototype.send = function guardedSend() { throw new TypeError('network disabled in the lab'); };
}
