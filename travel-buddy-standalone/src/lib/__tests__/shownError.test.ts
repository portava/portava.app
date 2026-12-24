import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { setActiveLocale, type Catalog } from '../../i18n/core.ts';
import { ar } from '../../i18n/catalogs/ar/index.ts';
import { vi } from '../../i18n/catalogs/vi/index.ts';
import { shownError } from '../shownError.ts';

// What fetch throws on every phone, whatever its language.
const offline = new TypeError('Network request failed');
afterEach(() => setActiveLocale('en', null));

it('English shows what was thrown', () => {
  assert.equal(shownError(offline, 'Could not save.'), 'Network request failed');
  assert.equal(shownError('no words', 'Could not save.'), 'Could not save.');
});

for (const [locale, catalog, connection, ours] of [
  ['vi', vi, 'Hãy kiểm tra kết nối rồi thử lại.', 'Không thể lưu phụ đề.'],
  ['ar', ar, 'يُرجى التحقق من الاتصال وإعادة المحاولة.', 'تعذّر حفظ التسميات التوضيحية.'],
] as const) {
  it(`${locale}: a sentence of ours stays, and the English of the phone does not reach the person`, () => {
    setActiveLocale(locale, catalog as Catalog);
    assert.equal(shownError(new Error(ours), 'other'), ours);
    assert.equal(shownError(offline, ours), connection);
    assert.equal(shownError(new Error("Location 'file:///a.jpg' isn't readable."), ours), ours);
  });
}
