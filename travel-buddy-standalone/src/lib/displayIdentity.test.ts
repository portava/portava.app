/**
 * displayIdentity tests — node:test + node:assert only.
 * Run: node --import tsx/esm --test src/lib/displayIdentity.test.ts
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  handleUnderName,
  identityHandle,
  identityRealName,
  personLines,
  primaryIdentityText,
  secondaryIdentityText,
  withoutHandleAsName,
} from './displayIdentity.ts';
import { DISPLAY_NAME_MAX_LENGTH } from '../utils/identity.ts';

describe('displayIdentity', () => {
  describe('identityHandle', () => {
    it('prefers handle over username', () => {
      assert.equal(identityHandle({ handle: 'kai', username: 'other' }), 'kai');
    });
    it('falls back to username', () => {
      assert.equal(identityHandle({ username: 'wanda' }), 'wanda');
    });
    it('strips a leading @', () => {
      assert.equal(identityHandle({ handle: '@kai' }), 'kai');
    });
    it('returns null for empty/blank values', () => {
      assert.equal(identityHandle({ handle: `deleted_${'0a'.repeat(16)}` }), null); // the stand-in of a deleted account
      assert.equal(identityHandle({ handle: 'deleted_scenes' }), 'deleted_scenes');
      assert.equal(identityHandle({ handle: '  ', username: '' }), null);
      assert.equal(identityHandle(null), null);
      assert.equal(identityHandle(undefined), null);
    });
  });

  describe('identityRealName', () => {
    it('prefers displayName, then name, then fullName', () => {
      assert.equal(identityRealName({ displayName: 'Kai R', name: 'K', fullName: 'F' }), 'Kai R');
      assert.equal(identityRealName({ name: 'Kai', fullName: 'F' }), 'Kai');
      assert.equal(identityRealName({ fullName: 'Full Name' }), 'Full Name');
    });
    it('treats blank strings as missing (server sends null when hidden)', () => {
      assert.equal(identityRealName({ displayName: '  ', name: '' }), null);
    });
  });

  describe('a handle sent in the name field', () => {
    it('is not a real name, with or without the @', () => {
      for (const displayName of ['kai', '@kai']) {
        assert.equal(primaryIdentityText(withoutHandleAsName({ displayName, username: 'kai' })), '@kai');
      }
      assert.equal(primaryIdentityText(withoutHandleAsName({ displayName: 'Kai', username: 'kai' })), 'Kai', 'a name somebody wrote stays a name');
      assert.equal(primaryIdentityText(withoutHandleAsName({ displayName: 'Kai', username: null })), 'Kai');
    });
    it('is nothing at all when it is the stand-in of a deleted account', () => {
      const standIn = `deleted_${'0a'.repeat(16)}`;
      for (const name of [standIn, `@${standIn}`]) {
        assert.deepEqual(withoutHandleAsName({ name, username: standIn }), { name: null, handle: null });
        assert.equal(primaryIdentityText(withoutHandleAsName({ name, username: standIn }), 'Contributor'), 'Contributor');
      }
    });
  });

  describe('handleUnderName', () => {
    it('is the @handle under any real name, and nothing under the @handle itself', () => {
      assert.equal(handleUnderName({ name: 'Mira', handle: 'mira' }), '@mira');
      assert.equal(handleUnderName({ name: null, handle: 'mira' }), null);
      assert.equal(handleUnderName({ displayName: '@mira', handle: 'mira' }), null);
      assert.equal(handleUnderName({ name: 'Mira', handle: null }), null);
    });
  });

  describe('personLines', () => {
    it('the bare handle in the place of the name is "@handle", once', () => {
      assert.deepEqual(personLines('mira', '@mira'), { title: '@mira', subtitle: null });
      assert.deepEqual(personLines('@mira', null), { title: '@mira', subtitle: null });
      assert.deepEqual(personLines('@mira', '@mira'), { title: '@mira', subtitle: null });
      assert.deepEqual(personLines('', '@mira'), { title: '@mira', subtitle: null });
    });
    it('a shown name keeps the handle below it, and any other second line stays', () => {
      assert.deepEqual(personLines('Mira Okta', '@mira'), { title: 'Mira Okta', subtitle: '@mira' });
      assert.deepEqual(personLines('Mira Okta', 'Trip Crew'), { title: 'Mira Okta', subtitle: 'Trip Crew' });
      assert.deepEqual(personLines('@mira', 'Trip Crew'), { title: '@mira', subtitle: 'Trip Crew' });
    });
    it('names nobody who is withheld', () => {
      const standIn = `deleted_${'0a'.repeat(16)}`;
      for (const [title, subtitle] of [[standIn, `@${standIn}`], [standIn, null], [`@${standIn}`, null], [null, null], ['', '']] as const) {
        assert.deepEqual(personLines(title, subtitle), { title: 'Traveler', subtitle: null });
      }
      assert.equal(personLines(null, null, 'Buddy').title, 'Buddy');
    });
  });

  describe('primaryIdentityText', () => {
    it('says what the surface says for somebody of whom nothing is known', () => {
      assert.equal(primaryIdentityText({ name: null, handle: null }, 'Unknown'), 'Unknown');
      assert.equal(primaryIdentityText({ name: null, handle: 'kai' }, 'Unknown'), '@kai');
    });
    it('shows the real name when the subject opted in (server sent it)', () => {
      assert.equal(primaryIdentityText({ displayName: 'Kai Rivera', handle: 'kai' }), 'Kai Rivera');
    });
    it('shows @handle when the name is hidden (null from server)', () => {
      assert.equal(primaryIdentityText({ displayName: null, handle: 'kai' }), '@kai');
    });
    it('does not double the @ for handles stored with one', () => {
      assert.equal(primaryIdentityText({ handle: '@kai' }), '@kai');
    });
    it('truncates legacy over-limit real names to the shared limit with an ellipsis', () => {
      const long = 'A'.repeat(60);
      const out = primaryIdentityText({ displayName: long, handle: 'kai' });
      assert.equal(out, 'A'.repeat(DISPLAY_NAME_MAX_LENGTH) + '…');
    });
    it('falls back to Traveler when nothing is available', () => {
      assert.equal(primaryIdentityText({}), 'Traveler');
      assert.equal(primaryIdentityText(null), 'Traveler');
    });
  });

  describe('secondaryIdentityText', () => {
    it('returns @handle under a real name', () => {
      assert.equal(secondaryIdentityText({ displayName: 'Kai Rivera', handle: 'kai' }), '@kai');
    });
    it('returns null when the primary line is already the handle', () => {
      assert.equal(secondaryIdentityText({ displayName: null, handle: 'kai' }), null);
    });
    it('returns null when name and handle would duplicate', () => {
      assert.equal(secondaryIdentityText({ displayName: 'kai', handle: 'kai' }), null);
      assert.equal(secondaryIdentityText({ displayName: '@kai', handle: 'kai' }), null);
    });
    it('returns null when there is no handle', () => {
      assert.equal(secondaryIdentityText({ displayName: 'Kai Rivera' }), null);
    });
  });
});
