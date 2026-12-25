/** Names in other languages where the app shows letters for a face, and short city names where a field waits for enough of them. */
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

test('a Thai name has the consonant that its first word begins with, also where a vowel is written in front of it', () => {
  assert.deepEqual(['สมชาย', 'เสาวลักษณ์', 'ไพลิน'].map(signOf), ['ส', 'ส', 'พ']);
  assert.deepEqual(['สมชาย ใจดี', 'เสาวลักษณ์', '山田太郎', '山田 太郎', 'ﾔﾏﾀﾞ'].map((name) => fallbackInitials({ name })), ['สจ', 'ส', '山', '山太', 'ﾔ']);
});

test('the small words inside a Spanish, Portuguese or French name have no letter of their own', () => {
  const names = { 'João da Silva': 'JS', 'María de los Ángeles García López': 'MÁ', 'Zé dos Santos': 'ZS', 'Anne de La Tour': 'AL', 'émile zola': 'ÉZ', 'Da Nguyen': 'DN', 'Maria De Souza': 'MD', 'Ana de': 'AD' };
  for (const [name, letters] of Object.entries(names)) assert.equal(fallbackInitials({ name }), letters, name);
});

test('a host is not called by the family name alone', () => {
  assert.deepEqual(['Maria Santos', '김 민준', '王 小明', '김민준'].map(firstName), ['Maria', '김 민준', '王 小明', '김민준']);
});

test('a whole city name in two signs counts as enough, two Latin letters do not', () => {
  for (const city of ['다낭', '岘港', '다낭'.normalize('NFD'), ' 河内 ', 'Huế', 'フエ', 'ดานัง']) assert.ok(lettersTyped(city) > 2, city);
  for (const city of ['Da', '다', '', '  ', 'ㄷ']) assert.ok(lettersTyped(city) <= 2, city);
});
