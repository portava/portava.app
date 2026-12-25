/** Names in Korean and Chinese where the app shows letters for a face, and short city names where a field waits for enough of them. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fallbackInitials } from '../../utils/identity.ts';
import { firstName } from '../inLine.ts';
import { lettersTyped, signOf } from '../signNames.ts';

test('one sign stands for a Korean or Chinese name, and other names keep their two letters', () => {
  const names = { 김민준: '김', '김민준 ': '김', 남궁민수: '남', 王小明: '王', '@민준': '민', 'さくら': 'さ' };
  for (const [name, sign] of Object.entries(names)) assert.equal(signOf(name), sign, name);
  assert.equal(signOf('김민준'.normalize('NFD')), '김', 'a name that comes in pieces, as from the name of a file');
  for (const name of ['Minjun', 'Đặng', 'سارة', '', '@', '7eleven']) assert.equal(signOf(name), null, name);
  assert.deepEqual(['김민준', '王小明', 'alice', 'Maria Santos', '김 민준'].map((name) => fallbackInitials({ name })), ['김', '王', 'AL', 'MS', '김민']);
});

test('a host is not called by the family name alone', () => {
  assert.deepEqual(['Maria Santos', '김 민준', '王 小明', '김민준'].map(firstName), ['Maria', '김 민준', '王 小明', '김민준']);
});

test('a whole city name in two signs counts as enough, two Latin letters do not', () => {
  for (const city of ['다낭', '岘港', '다낭'.normalize('NFD'), ' 河内 ', 'Huế']) assert.ok(lettersTyped(city) > 2, city);
  for (const city of ['Da', '다', '', '  ', 'ㄷ']) assert.ok(lettersTyped(city) <= 2, city);
});
