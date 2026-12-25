import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { setActiveLocale, type Catalog } from '../../i18n/core.ts';
import { ar } from '../../i18n/catalogs/ar/index.ts';
import { vi } from '../../i18n/catalogs/vi/index.ts'; import { ko } from '../../i18n/catalogs/ko/index.ts'; import { zh } from '../../i18n/catalogs/zh/index.ts';
import { shownError } from '../shownError.ts';

// What fetch throws on every phone, whatever its language.
const offline = new TypeError('Network request failed');
afterEach(() => setActiveLocale('en', null));

it('English shows what was thrown', () => {
  assert.equal(shownError(offline, 'Could not save.'), 'Network request failed');
  assert.equal(shownError('no words', 'Could not save.'), 'Could not save.');
});

for (const [locale, catalog, connection, ours] of [
  ['vi', vi, 'Không kết nối được mạng', 'Không thể lưu phụ đề.'],
  ['ar', ar, 'تعذّر الاتصال بالشبكة', 'تعذّر حفظ التسميات التوضيحية.'],
  ['ko', ko, ko.ui.networkRequestFailed, '자막을 저장하지 못했어요.'],
  ['zh', zh, zh.ui.networkRequestFailed, '无法保存字幕。'],
] as const) {
  it(`${locale}: a sentence of ours stays, and the English of the phone does not reach the person`, () => {
    setActiveLocale(locale, catalog as Catalog);
    assert.equal(shownError(new Error(ours), 'other'), ours);
    assert.equal(shownError(offline, ours), connection);
    assert.equal(shownError(new Error("Location 'file:///a.jpg' isn't readable."), ours), ours);
    assert.equal(shownError(new Error('The file “a.jpg” couldn’t be opened because there is no such file.'), ours), ours);
  });
}
