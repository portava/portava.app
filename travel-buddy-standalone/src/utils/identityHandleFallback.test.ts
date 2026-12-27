/**
 * A person who does not show a name is "@handle" everywhere, and the letters in
 * an empty avatar are those of the handle, never the "@".
 * Run with:  node --import tsx/esm --test src/utils/identityHandleFallback.test.ts
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fallbackInitials, resolveDisplayName } from './identity.ts';

describe('a person without a shown name', () => {
  it('is named by the handle with its @', () => {
    assert.equal(resolveDisplayName({ displayName: null, name: null, username: 'lab_ana' }), '@lab_ana');
    assert.equal(resolveDisplayName({ name: null, handle: '@lab_ana' }), '@lab_ana');
    assert.equal(resolveDisplayName({ displayName: 'Ana Reyes', username: 'lab_ana' }), 'Ana Reyes');
    assert.equal(resolveDisplayName({}), 'Traveler');
  });

  it('gets the letters of the handle', () => {
    assert.equal(fallbackInitials({ displayName: '@lab_ana' }), 'LA');
    assert.equal(fallbackInitials({ handle: 'lab_ana' }), 'LA');
    assert.equal(fallbackInitials({ displayName: 'Maria Santos' }), 'MS');
  });
});
