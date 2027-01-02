import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { answeredElsewhere } from '../answerAddress.ts';

const from = (url: string, redirected = false) => ({ url, redirected });

test('an answer from the asked address, with or without the stamp a phone adds, is ours', () => {
  for (const asked of ['https://api.test/api/x', 'https://api.test/api/x?a=1', 'https://api.test/api/x?a=b%20c&d=2']) {
    const stamp = `${asked.includes('?') ? '&' : '?'}_=1798102396563`;
    assert.equal(answeredElsewhere(from(asked), asked), false);
    assert.equal(answeredElsewhere(from(asked + stamp), asked), false);
  }
  assert.equal(answeredElsewhere(from(''), 'https://api.test/api/x'), false, 'a transport that names no address');
});

test('every other address is another address', () => {
  const asked = 'https://api.test/api/x?a=1';
  for (const url of [
    'https://other.test/api/x?a=1&_=1798102396563', 'http://api.test/api/x?a=1&_=1798102396563',
    'https://api.test/api/y?a=1&_=1798102396563', 'https://api.test/api/x?a=2&_=1798102396563',
    'https://api.test/api/x?_=1798102396563', 'https://api.test/api/x?a=1&_=1798102396563&b=2',
    'https://api.test/api/x?a=1&_=abc', 'https://api.test/api/x?a=1&_=', 'https://api.test/api/x?a=1&_=1&_=2',
    'https://api.test/api/x?a=1&_=1#part', 'https://api.test/api/x?a=1&b_=1',
  ]) assert.equal(answeredElsewhere(from(url), asked), true, url);
  assert.equal(answeredElsewhere(from(asked, true), asked), true, 'a redirect that ends at the same address');
  assert.equal(answeredElsewhere(from('https://api.test/api/x_=1'), 'https://api.test/api/x'), true);
});

// Eleven files once held their own comparison, and all eleven refused a phone's good answers. The two
// left out here only send POST and DELETE, which a phone does not stamp.
test('no file compares the address of an answer by itself', () => {
  const root = join(import.meta.dirname, '..', '..', '..');
  const own = /\b(?:response|res|r)\.redirected\s*\|\||\b(?:response|res|r)\.url\s*&&[^;\n]*\.url\b[^;\n]*!==|(?:response|res|r)\.url\s*!==\s*(?:uri|url|endpoint|target)/;
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name) && own.test(readFileSync(path, 'utf8'))) found.push(path.slice(root.length + 1));
    }
  };
  walk(join(root, 'src')); walk(join(root, 'app'));
  assert.deepEqual(found.sort(), ['src/lib/answerAddress.ts', 'src/lib/batchSignMedia.ts', 'src/services/mediaBrowserSession.ts']);
});
