/** Names typed in the person's own language are sent as the server stores them, and a wrong guess is never made. */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { ar } from '../../i18n/catalogs/ar/index.ts';
import { vi } from '../../i18n/catalogs/vi/index.ts';
import { setActiveLocale, type Catalog } from '../../i18n/core.ts';
import { codeText, countryName } from '../../i18n/index.ts';
import { LANGUAGE_DICTIONARY } from '../../platform/input-assistance/data/languages.ts';
import { COUNTRY_DICTIONARY } from '../../platform/input-assistance/data/countries.ts';
import { storedCategory, storedCity, storedCountry, storedLanguage, storedLanguages } from '../typedNames.ts';
import { meetingPlaceStored, meetingPlaceText, PUBLIC_ZONES } from '../rentBuddyPublicZones.ts';

const speak = (locale: 'en' | 'vi' | 'ar') => setActiveLocale(locale, locale === 'en' ? null : ({ vi, ar }[locale] as Catalog));
afterEach(() => speak('en'));

test('Vietnamese and Arabic names become the stored ones, however they are typed', () => {
  for (const [locale, name, cities, languages, countries] of [
    ['vi', 'as typed on a Vietnamese phone', ['Đà Nẵng', 'da nang', ' ĐÀ NẴNG '], ['tiếng Việt', 'Việt', 'Vietnamese'], ['Việt Nam', 'viet nam']],
    ['ar', 'as typed on an Arabic phone', ['دا نانغ', 'Da Nang'], ['الفيتنامية', 'فيتنامي', 'اللغة الفيتنامية'], ['فيتنام', 'Vietnam']],
  ] as const) {
    speak(locale);
    for (const typed of cities) assert.equal(storedCity(typed), 'Da Nang', `${name}: ${typed}`);
    for (const typed of languages) assert.equal(storedLanguage(typed), 'Vietnamese', `${name}: ${typed}`);
    for (const typed of countries) assert.equal(storedCountry(typed), 'Vietnam', `${name}: ${typed}`);
  }
});

test('every language, country and kind of Buddy the app shows in the own language can be typed back', () => {
  for (const locale of ['vi', 'ar'] as const) {
    speak(locale);
    for (const { label } of LANGUAGE_DICTIONARY) assert.equal(storedLanguage(codeText(label)), label, `${locale}: ${codeText(label)}`);
    for (const { label } of COUNTRY_DICTIONARY) assert.equal(storedCountry(countryName(label)), label, `${locale}: ${countryName(label)}`);
    for (const code of ['food', 'culture', 'nature', 'nightlife', 'arrival']) assert.equal(storedCategory(codeText(code)), code, `${locale}: ${codeText(code)}`);
  }
});

test('what is not known is sent as it was typed, and the English app changes nothing but spaces around it', () => {
  for (const locale of ['en', 'vi', 'ar'] as const) {
    speak(locale);
    assert.equal(storedCity(' Nha Trang '), 'Nha Trang');
    assert.equal(storedLanguage('Klingon'), 'Klingon');
    assert.equal(storedCategory('ghost tours'), 'ghost tours');
  }
  speak('en');
  for (const typed of ['da nang', 'viet', 'HANOI']) assert.equal(storedCity(typed), typed);
  assert.equal(storedCity('Đà Nẵng'), 'Da Nang');
});

test('several languages in one field are each stored by their name', () => {
  speak('vi');
  assert.equal(storedLanguages('tiếng Anh, tiếng Nhật'), 'English, Japanese');
  assert.equal(storedLanguages(' , '), '');
  speak('ar');
  assert.equal(storedLanguages('الإنجليزية، اليابانية'), 'English, Japanese');
});

test('a suggested meeting place that somebody edits and puts back is the suggestion again', () => {
  for (const { value, label } of PUBLIC_ZONES) assert.equal(meetingPlaceStored(meetingPlaceText(value)), value, label);
  assert.equal(meetingPlaceStored('The blue door'), 'The blue door');
});
