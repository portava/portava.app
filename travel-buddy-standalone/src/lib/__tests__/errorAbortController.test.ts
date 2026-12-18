import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorAbortController } from '../errorAbortController.ts';

it('keeps the first error, and listeners can read it, when the runtime drops abort reasons', () => {
  const Native = globalThis.AbortController;
  // What React Native's abort-controller package does: the signal never carries a reason.
  globalThis.AbortController = class extends Native {
    constructor() { super(); Object.defineProperty(this.signal, 'reason', { value: undefined }); }
  };
  try {
    const controller = errorAbortController();
    const first = new Error('timed out');
    let heard: Error | null = null;
    controller.signal.addEventListener('abort', () => { heard = controller.error(); });
    assert.equal(controller.error(), null);
    controller.abort(first);
    controller.abort(new Error('cancelled'));
    assert.equal(controller.signal.aborted, true);
    assert.equal(controller.signal.reason, undefined);
    assert.equal(heard, first);
    assert.equal(controller.error(), first);
  } finally { globalThis.AbortController = Native; }
});

it('no app code reads signal.reason, which is always undefined in React Native', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url).href);
  const offenders: string[] = [];
  let scanned = 0;
  for (const dir of ['src', 'app', 'components', 'hooks']) {
    for (const entry of readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(entry) || /\.test\.tsx?$|__tests__/.test(entry)) continue;
      scanned++;
      const code = readFileSync(join(root, dir, entry), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
      if (/\bsignal\s*(\?|!)?\.\s*reason\b/i.test(code)) offenders.push(join(dir, entry));
    }
  }
  assert.ok(scanned > 500, `only ${scanned} files were scanned`);
  assert.deepEqual(offenders, [], 'use errorAbortController (src/lib/errorAbortController.ts) and read error()');
});
