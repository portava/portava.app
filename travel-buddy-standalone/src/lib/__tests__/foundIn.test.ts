/** Searching in a list the phone has already: a name is found however it is typed. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foundIn } from '../foundIn.ts';

test('accents, capitals and the two Japanese alphabets do not count', () => {
  for (const [typed, name] of [['jose', 'José García'], ['JOÃO', 'Joao'], ['nguyen van', 'Nguyễn Văn An'], ['dang', 'Đặng'], ['たろう', 'ヤマダ タロウ'], ['ﾀﾛｳ', 'タロウ'], ['김', '김민준'.normalize('NFD')], ['เสาว', 'เสาวลักษณ์']]) assert.ok(foundIn(typed!, name), typed);
});

test('one of several names is enough, a missing one is no hit, and nothing typed finds everybody', () => {
  assert.equal(foundIn('ana', null, 'ana_99'), true);
  assert.equal(foundIn('ana', null, undefined, 'Bruno'), false);
  assert.equal(foundIn('が', 'かき'), false, 'a voiced sound is another sound');
  assert.equal(foundIn('  ', null), true);
});
