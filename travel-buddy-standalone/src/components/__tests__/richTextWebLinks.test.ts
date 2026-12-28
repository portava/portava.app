import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSegments, withWebLinks } from '../richTextSegments.ts';

test('web links preserve annotated mentions, hashtags, and every punctuation character', () => {
  const content = '@alice visit (https://example.com/guide#stay), then #travel.';
  const tagStart = content.indexOf('#travel');
  const segments = withWebLinks(buildSegments(content, [
    { type: 'user', id: 'alice-id', matchToken: 'alice', startChar: 0, endChar: 6 },
  ], [{ slug: 'travel', startChar: tagStart, endChar: tagStart + 7 }]));

  assert.deepEqual(segments.filter(s => s.kind === 'webLink').map(s => s.url), ['https://example.com/guide#stay']);
  assert.equal(segments.filter(s => s.kind === 'mention').length, 1);
  assert.equal(segments.filter(s => s.kind === 'hashtag').length, 1);
  assert.equal(segments.map(s => 'text' in s ? s.text : s.displayText).join(''), content);
});

test('trims sentence punctuation and unmatched closers without cutting balanced URL parentheses', () => {
  const content = 'See (https://en.wikipedia.org/wiki/Paris_(mythology)). Try http://example.com/a?x=1!';
  const segments = withWebLinks([{ kind: 'plain', text: content }]);
  assert.deepEqual(segments.filter(s => s.kind === 'webLink').map(s => s.url), [
    'https://en.wikipedia.org/wiki/Paris_(mythology)', 'http://example.com/a?x=1',
  ]);
  assert.equal(segments.map(s => 'text' in s ? s.text : s.displayText).join(''), content);
});

test('non-web schemes and embedded protocol text remain plain text', () => {
  const text = 'javascript:https://example.com data:text/html,https://example.com ftp://example.com mailto:help@example.com rumazi://trip/1';
  assert.deepEqual(withWebLinks([{ kind: 'plain', text }]), [{ kind: 'plain', text }]);
});

test('blocked mention annotations remain non-interactive even when they contain a web-looking token', () => {
  const text = 'https://example.com';
  const segments = buildSegments(text, [{ type: 'user', id: 'hidden', matchToken: text, startChar: 0, endChar: text.length, isBlocked: true }], []);
  assert.deepEqual(withWebLinks(segments), segments);
});
