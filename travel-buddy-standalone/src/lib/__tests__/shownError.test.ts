import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { setActiveLocale, type Catalog } from '../../i18n/core.ts';
import { ar } from '../../i18n/catalogs/ar/index.ts';
import { vi } from '../../i18n/catalogs/vi/index.ts'; import { ko } from '../../i18n/catalogs/ko/index.ts'; import { zh } from '../../i18n/catalogs/zh/index.ts'; import { es } from '../../i18n/catalogs/es/index.ts'; import { pt } from '../../i18n/catalogs/pt/index.ts'; import { fr } from '../../i18n/catalogs/fr/index.ts'; import { ja } from '../../i18n/catalogs/ja/index.ts'; import { th } from '../../i18n/catalogs/th/index.ts';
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
  ['es', es, es.ui.networkRequestFailed, 'No se pudieron guardar los subtítulos.'], ['pt', pt, pt.ui.networkRequestFailed, 'Tente salvar as legendas novamente.'], ['fr', fr, fr.ui.networkRequestFailed, 'Impossible d’enregistrer les sous-titres.'],
  ['ja', ja, ja.ui.networkRequestFailed, '字幕を保存できませんでした。'], ['th', th, th.ui.networkRequestFailed, 'ไม่สามารถบันทึกคำบรรยายได้'],
] as const) {
  it(`${locale}: a sentence of ours stays, and the English of the phone does not reach the person`, () => {
    setActiveLocale(locale, catalog as Catalog);
    assert.equal(shownError(new Error(ours), 'other'), ours);
    assert.equal(shownError(offline, ours), connection);
    assert.equal(shownError(new Error("Location 'file:///a.jpg' isn't readable."), ours), ours);
    assert.equal(shownError(new Error('The file “a.jpg” couldn’t be opened because there is no such file.'), ours), ours);
  });
}
