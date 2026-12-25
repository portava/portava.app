/** Names typed in the person's own language are sent as the server stores them, and a wrong guess is never made. */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { ar } from '../../i18n/catalogs/ar/index.ts';
import { vi } from '../../i18n/catalogs/vi/index.ts'; import { ko } from '../../i18n/catalogs/ko/index.ts'; import { zh } from '../../i18n/catalogs/zh/index.ts';
import { setActiveLocale, type Catalog } from '../../i18n/core.ts'; import { es } from '../../i18n/catalogs/es/index.ts'; import { pt } from '../../i18n/catalogs/pt/index.ts'; import { fr } from '../../i18n/catalogs/fr/index.ts'; import { ja } from '../../i18n/catalogs/ja/index.ts'; import { th } from '../../i18n/catalogs/th/index.ts';
import { codeText, countryName } from '../../i18n/index.ts'; import { APP_LOCALES, type AppLocale } from '../../i18n/locales.ts';
import { LANGUAGE_DICTIONARY } from '../../platform/input-assistance/data/languages.ts';
import { COUNTRY_DICTIONARY } from '../../platform/input-assistance/data/countries.ts';
import { otherNamesOf, storedCategory, storedCity, storedCountry, storedLanguage, storedLanguages } from '../typedNames.ts';
import { countryToStore } from '../tripEventWords.ts'; import { meetingPlaceStored, meetingPlaceText, PUBLIC_ZONES } from '../rentBuddyPublicZones.ts';

const speak = (locale: AppLocale) => setActiveLocale(locale, locale === 'en' ? null : ({ vi, ar, ko, zh, es, pt, fr, ja, th }[locale] as Catalog));
afterEach(() => speak('en'));

test('names in other languages become the stored ones, however they are typed', () => {
  for (const [locale, name, cities, languages, countries] of [
    ['vi', 'as typed on a Vietnamese phone', ['Đà Nẵng', 'da nang', ' ĐÀ NẴNG '], ['tiếng Việt', 'Việt', 'Vietnamese'], ['Việt Nam', 'viet nam']],
    ['ar', 'as typed on an Arabic phone', ['دا نانغ', 'Da Nang'], ['الفيتنامية', 'فيتنامي', 'اللغة الفيتنامية'], ['فيتنام', 'Vietnam']],
    ['ko', 'as typed on a Korean phone', ['다낭', '다낭시', '다낭'.normalize('NFD'), 'da nang'], ['베트남어', '베트남말', '월남어'], ['베트남', '베 트 남']],
    ['zh', 'as typed on a Chinese phone', ['岘港', '岘港市', '峴港'], ['越南语', '越南文', '越南话'], ['越南', 'viet nam']],
    ['es', 'as typed on a Spanish phone', ['Da Nang', 'danang'], ['vietnamita', 'Vietnamita ', 'idioma vietnamita', 'el vietnamita'], ['Vietnam', 'viet nam']],
    ['pt', 'as typed on a Brazilian phone', ['Da Nang', 'DANANG'], ['vietnamita', 'o vietnamita'], ['Vietnã', 'vietna', 'Vietname', 'o Vietnã']],
    ['fr', 'as typed on a French phone', ['Da Nang', 'Đà Nẵng'], ['vietnamien', 'le vietnamien'], ['Viêt Nam', 'le Vietnam', 'viet-nam']],
    ['ja', 'as typed on a Japanese phone', ['ダナン', 'ダナン市', 'ﾀﾞﾅﾝ', 'だなん', 'ダナン'.normalize('NFD')], ['ベトナム語', 'ヴェトナム語', 'べとなむ語'], ['ベトナム', 'ヴェトナム', 'ﾍﾞﾄﾅﾑ', 'べとなむ']],
    ['th', 'as typed on a Thai phone', ['ดานัง', 'เมืองดานัง', 'ดา นัง'], ['ภาษาเวียดนาม', 'เวียดนาม'], ['เวียดนาม', 'ประเทศเวียดนาม']],
  ] as const) {
    speak(locale);
    for (const typed of cities) assert.equal(storedCity(typed), 'Da Nang', `${name}: ${typed}`);
    for (const typed of languages) assert.equal(storedLanguage(typed), 'Vietnamese', `${name}: ${typed}`);
    for (const typed of countries) assert.equal(storedCountry(typed), 'Vietnam', `${name}: ${typed}`);
  }
});

test('every language, country and kind of Buddy the app shows in the own language can be typed back', () => {
  for (const locale of APP_LOCALES.filter((one) => one !== 'en')) {
    speak(locale);
    for (const { label } of LANGUAGE_DICTIONARY) assert.equal(storedLanguage(codeText(label)), label, `${locale}: ${codeText(label)}`);
    for (const { label } of COUNTRY_DICTIONARY) assert.equal(storedCountry(countryName(label)), label, `${locale}: ${countryName(label)}`);
    for (const code of ['food', 'culture', 'nature', 'nightlife', 'arrival']) assert.equal(storedCategory(codeText(code)), code, `${locale}: ${codeText(code)}`);
  }
});

test('what is not known is sent as it was typed, and the English app changes nothing but spaces around it', () => {
  for (const locale of APP_LOCALES) {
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
  speak('es');
  assert.deepEqual(['Holanda', 'inglaterra', 'EE.UU.', 'los Estados Unidos', 'Corea', 'Birmania', 'chequia', 'Salvador', 'Cataluña'].map(storedCountry), ['Netherlands', 'United Kingdom', 'United States', 'United States', 'South Korea', 'Myanmar', 'Czech Republic', 'El Salvador', 'Cataluña']);
  assert.deepEqual(['chino', 'castellano', 'mandarin', 'catalán'].map(storedLanguage), ['Mandarin', 'Spanish', 'Mandarin', 'catalán']);
  speak('pt');
  assert.deepEqual(['EUA', 'Inglaterra', 'Polónia', 'Irão', 'Coreia', 'Grã Bretanha'].map(storedCountry), ['United States', 'United Kingdom', 'Poland', 'Iran', 'South Korea', 'United Kingdom']);
  speak('fr');
  assert.deepEqual(['Hollande', 'l’Angleterre', 'Etats-Unis', 'la Birmanie', 'Swaziland'].map(storedCountry), ['Netherlands', 'United Kingdom', 'United States', 'Myanmar', 'Eswatini']);
  assert.deepEqual(['Hanoï', 'Hô-Chi-Minh-Ville', 'Hué'].map(storedCity), ['Hanoi', 'Ho Chi Minh City', 'Hué']);
  speak('ja');
  assert.deepEqual(['アメリカ', '米国', '英国', 'イングランド', 'オランダ', 'グルジア', '台湾', '関西'].map(storedCountry), ['United States', 'United States', 'United Kingdom', 'United Kingdom', 'Netherlands', 'Georgia', 'Taiwan', '関西']);
  assert.deepEqual(['ホーチミン', 'ホー・チ・ミン市', 'サイゴン', 'ハノイ市', 'ニャチャン'].map(storedCity), ['Ho Chi Minh City', 'Ho Chi Minh City', 'Ho Chi Minh City', 'Hanoi', 'ニャチャン']);
  assert.deepEqual(['中国語', 'ハングル', 'にほんご', '広東語'].map(storedLanguage), ['Mandarin', 'Korean', 'Japanese', '広東語']);
  speak('th');
  assert.deepEqual(['อเมริกา', 'สหรัฐฯ', 'อังกฤษ', 'เกาหลี', 'พม่า', 'เมืองไทย', 'ฮอลแลนด์', 'ล้านนา'].map(storedCountry), ['United States', 'United States', 'United Kingdom', 'South Korea', 'Myanmar', 'Thailand', 'Netherlands', 'ล้านนา']);
  assert.deepEqual(['โฮจิมินห์', 'โฮจิมินห์ ซิตี้', 'ไซ่ง่อน', 'ญาจาง'].map(storedCity), ['Ho Chi Minh City', 'Ho Chi Minh City', 'Ho Chi Minh City', 'ญาจาง']);
  assert.deepEqual(['ภาษาจีน', 'จีนกลาง', 'ภาษาถิ่น'].map(storedLanguage), ['Mandarin', 'Mandarin', 'ภาษาถิ่น']);
});

test('no everyday name of one country or language is the name of another one', () => {
  for (const locale of APP_LOCALES.filter((one) => one !== 'en')) {
    speak(locale);
    for (const { label } of COUNTRY_DICTIONARY) for (const name of otherNamesOf(label)) assert.equal(storedCountry(name), label, `${locale}: ${name}`);
    for (const { label } of LANGUAGE_DICTIONARY) for (const name of otherNamesOf(label)) assert.equal(storedLanguage(name), label, `${locale}: ${name}`);
  }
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
  speak('es');
  assert.equal(storedLanguages('inglés, francés y japonés'), 'English, French, Japanese');
  assert.equal(storedLanguages('inglés y catalán'), 'inglés y catalán', 'one that is not known leaves the text as it is');
  speak('fr');
  assert.equal(storedLanguages('anglais et chinois mandarin'), 'English, Mandarin');
  speak('ja');
  assert.equal(storedLanguages('英語と日本語'), 'English, Japanese');
  assert.equal(storedLanguages('英語、タイ語・中国語'), 'English, Thai, Mandarin');
  speak('th');
  assert.equal(storedLanguages('ภาษาอังกฤษ ภาษาญี่ปุ่น'), 'English, Japanese');
  assert.equal(storedLanguages('ไทยและอังกฤษ'), 'Thai, English');
});

test('a suggested meeting place that somebody edits and puts back is the suggestion again', () => {
  for (const { value, label } of PUBLIC_ZONES) assert.equal(meetingPlaceStored(meetingPlaceText(value)), value, label);
  assert.equal(meetingPlaceStored('The blue door'), 'The blue door');
});
