/** Names typed in the person's own language are sent as the server stores them, and a wrong guess is never made. */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { ar } from '../../i18n/catalogs/ar/index.ts';
import { vi } from '../../i18n/catalogs/vi/index.ts'; import { ko } from '../../i18n/catalogs/ko/index.ts'; import { zh } from '../../i18n/catalogs/zh/index.ts';
import { setActiveLocale, type Catalog } from '../../i18n/core.ts';
import { codeText, countryName } from '../../i18n/index.ts';
import { LANGUAGE_DICTIONARY } from '../../platform/input-assistance/data/languages.ts';
import { COUNTRY_DICTIONARY } from '../../platform/input-assistance/data/countries.ts';
import { storedCategory, storedCity, storedCountry, storedLanguage, storedLanguages } from '../typedNames.ts';
import { countryToStore } from '../tripEventWords.ts'; import { meetingPlaceStored, meetingPlaceText, PUBLIC_ZONES } from '../rentBuddyPublicZones.ts';

const speak = (locale: 'en' | 'vi' | 'ar' | 'ko' | 'zh') => setActiveLocale(locale, locale === 'en' ? null : ({ vi, ar, ko, zh }[locale] as Catalog));
afterEach(() => speak('en'));

test('Vietnamese, Arabic, Korean and Chinese names become the stored ones, however they are typed', () => {
  for (const [locale, name, cities, languages, countries] of [
    ['vi', 'as typed on a Vietnamese phone', ['Đà Nẵng', 'da nang', ' ĐÀ NẴNG '], ['tiếng Việt', 'Việt', 'Vietnamese'], ['Việt Nam', 'viet nam']],
    ['ar', 'as typed on an Arabic phone', ['دا نانغ', 'Da Nang'], ['الفيتنامية', 'فيتنامي', 'اللغة الفيتنامية'], ['فيتنام', 'Vietnam']],
    ['ko', 'as typed on a Korean phone', ['다낭', '다낭시', '다낭'.normalize('NFD'), 'da nang'], ['베트남어', '베트남말', '월남어'], ['베트남', '베 트 남']],
    ['zh', 'as typed on a Chinese phone', ['岘港', '岘港市', '峴港'], ['越南语', '越南文', '越南话'], ['越南', 'viet nam']],
  ] as const) {
    speak(locale);
    for (const typed of cities) assert.equal(storedCity(typed), 'Da Nang', `${name}: ${typed}`);
    for (const typed of languages) assert.equal(storedLanguage(typed), 'Vietnamese', `${name}: ${typed}`);
    for (const typed of countries) assert.equal(storedCountry(typed), 'Vietnam', `${name}: ${typed}`);
  }
});

test('every language, country and kind of Buddy the app shows in the own language can be typed back', () => {
  for (const locale of ['vi', 'ar', 'ko', 'zh'] as const) {
    speak(locale);
    for (const { label } of LANGUAGE_DICTIONARY) assert.equal(storedLanguage(codeText(label)), label, `${locale}: ${codeText(label)}`);
    for (const { label } of COUNTRY_DICTIONARY) assert.equal(storedCountry(countryName(label)), label, `${locale}: ${countryName(label)}`);
    for (const code of ['food', 'culture', 'nature', 'nightlife', 'arrival']) assert.equal(storedCategory(codeText(code)), code, `${locale}: ${codeText(code)}`);
  }
});

test('what is not known is sent as it was typed, and the English app changes nothing but spaces around it', () => {
  for (const locale of ['en', 'vi', 'ar', 'ko', 'zh'] as const) {
    speak(locale);
    assert.equal(storedCity(' Nha Trang '), 'Nha Trang');
    assert.equal(storedLanguage('Klingon'), 'Klingon');
    assert.equal(storedCategory('ghost tours'), 'ghost tours');
  }
  speak('en');
  for (const typed of ['da nang', 'viet', 'HANOI']) assert.equal(storedCity(typed), typed);
  assert.equal(storedCity('Đà Nẵng'), 'Da Nang');
});

test('the everyday name is known too where the app shows another one, and a language that is not on the list stays as it is', () => {
  speak('ko');
  assert.deepEqual(['호주', '대한민국', '터키', '타이완'].map(storedCountry), ['Australia', 'South Korea', 'Turkey', 'Taiwan']);
  assert.deepEqual(['호주', '베트남', 'Atlantis'].map((typed) => countryToStore(typed)), ['Australia', 'Vietnam', 'Atlantis'], 'the country of an event');
  assert.deepEqual(['호치민', '호찌민 시', '사이공', '나트랑'].map(storedCity), ['Ho Chi Minh City', 'Ho Chi Minh City', 'Ho Chi Minh City', '나트랑']);
  assert.deepEqual(['중국어', '광둥어'].map(storedLanguage), ['Mandarin', '광둥어']);
  speak('zh');
  assert.deepEqual(['阿联酋', '中国台湾', '台灣'].map(storedCountry), ['United Arab Emirates', '中国台湾', 'Taiwan']);
  assert.deepEqual(['胡志明市', '西贡', '河内'].map(storedCity), ['Ho Chi Minh City', 'Ho Chi Minh City', 'Hanoi']);
  assert.deepEqual(['中文', '汉语', '普通话', '广东话'].map(storedLanguage), ['Mandarin', 'Mandarin', 'Mandarin', '广东话']);
});

test('several languages in one field are each stored by their name', () => {
  speak('vi');
  assert.equal(storedLanguages('tiếng Anh, tiếng Nhật'), 'English, Japanese');
  assert.equal(storedLanguages(' , '), '');
  speak('ar');
  assert.equal(storedLanguages('الإنجليزية، اليابانية'), 'English, Japanese');
  speak('ko');
  assert.equal(storedLanguages('영어, 일본어,한국말'), 'English, Japanese, Korean');
  speak('zh');
  assert.equal(storedLanguages('英文、日语，中文'), 'English, Japanese, Mandarin');
});

test('a suggested meeting place that somebody edits and puts back is the suggestion again', () => {
  for (const { value, label } of PUBLIC_ZONES) assert.equal(meetingPlaceStored(meetingPlaceText(value)), value, label);
  assert.equal(meetingPlaceStored('The blue door'), 'The blue door');
});
