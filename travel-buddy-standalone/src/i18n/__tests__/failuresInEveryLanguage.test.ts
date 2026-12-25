/**
 * lib/errorCopy.ts decides which failure a person reads. In every language it has to decide the same as in English,
 * and it has to find the end of our own sentences to say "check your connection" there.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { errorCopy, staffErrorCopy } from '../../lib/errorCopy.ts';
import { en } from '../catalogs/en/index.ts';
import { ar } from '../catalogs/ar/index.ts';
import { vi } from '../catalogs/vi/index.ts'; import { ko } from '../catalogs/ko/index.ts'; import { zh } from '../catalogs/zh/index.ts'; import { es } from '../catalogs/es/index.ts'; import { pt } from '../catalogs/pt/index.ts'; import { fr } from '../catalogs/fr/index.ts'; import { ja } from '../catalogs/ja/index.ts'; import { th } from '../catalogs/th/index.ts';
import { NAMES_CONNECTION, tr, TRY_AGAIN_AT_END, withStop, type MessageKey } from '../index.ts';
import { speaking } from '../testing/speaking.ts';

const OWN = { vi: 'Không thể gửi. Vui lòng thử lại.', ar: 'تعذّر الإرسال. يُرجى إعادة المحاولة.', ko: '보내지 못했어요. 다시 시도해 주세요.', zh: '无法发送。请重试。', es: 'No se pudo enviar. Inténtalo de nuevo.', pt: 'Não foi possível enviar. Tente novamente.', fr: 'Impossible d’envoyer. Veuillez réessayer.', ja: '送信できませんでした。もう一度お試しください。', th: 'ส่งไม่ได้ โปรดลองอีกครั้ง' } as const;
const OFFLINE = { vi: 'Không thể gửi. Hãy kiểm tra kết nối rồi thử lại.', ar: 'تعذّر الإرسال. يُرجى التحقق من الاتصال وإعادة المحاولة.', ko: '보내지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.', zh: '无法发送。请检查网络连接，然后重试。', es: `No se pudo enviar. ${es.common.checkConnectionTryAgain}`, pt: `Não foi possível enviar. ${pt.common.checkConnectionTryAgain}`, fr: `Impossible d’envoyer. ${fr.common.checkConnectionTryAgain}`, ja: `送信できませんでした。${ja.common.checkConnectionTryAgain}`, th: `ส่งไม่ได้ ${th.common.checkConnectionTryAgain}` } as const;

for (const locale of Object.keys(OWN) as (keyof typeof OWN)[]) describe(`a failure in ${locale}`, () => {
  const said = (failure: () => unknown) => speaking(locale, () => errorCopy(failure(), OWN[locale]));

  it('is the sentence of the screen when our own words speak to a developer', async () => {
    for (const key of ['ui.backendNotConfigured', 'ui.invalidApiEndpoint', 'media.unknownError'] as const) {
      assert.equal(await said(() => tr(key)), OWN[locale], key);
      assert.equal(await speaking(locale, () => staffErrorCopy(tr('circle.notFound'), OWN[locale])), OWN[locale]);
    }
    assert.equal(await said(() => '\u2068title\u2069: مطلوب'), OWN[locale], 'the check of a form');
  });

  it('names the connection when no answer came, whoever says so', async () => {
    for (const failure of [() => 'Load failed', () => new TypeError('Network request failed'), () => tr('common.networkError'), () => withStop(tr('common.networkError'))]) assert.equal(await said(failure), OFFLINE[locale]);
  });

  it('is what the server or the app says to a person, but not what a library throws in English', async () => {
    const texts = ['trips.theTripChatTakingTooLongOpen', 'telegraph.theMessageCouldNotSent', 'profile.usernameNotAvailable'] as const satisfies readonly MessageKey[];
    for (const key of texts) await speaking(locale, () => assert.equal(errorCopy(new Error(tr(key)), OWN[locale]), tr(key), key));
    assert.equal(await said(() => 'This buddy is not available on that date.'), 'This buddy is not available on that date.', 'an answer without a translation is still an answer');
    assert.equal(await said(() => new Error('Location is not readable for this picture.')), OWN[locale]);
  });
});

it('"Please try again." and a named connection are found in a translation wherever the English has them', () => {
  const texts = Object.entries(en).flatMap(([ns, entries]) => Object.entries(entries as Record<string, unknown>).flatMap(([name, text]) =>
    (typeof text === 'string' ? [{ text, own: [vi, ar, ko, zh, es, pt, fr, ja, th].map((all) => (all as unknown as Record<string, Record<string, string>>)[ns]![name]!) }] : [])));
  const ends = texts.filter(({ text }) => TRY_AGAIN_AT_END.test(text)), named = texts.filter(({ text }) => /\bcheck your (?:internet )?connection\b/i.test(text));
  assert.ok(ends.length > 300 && named.length > 30);
  assert.deepEqual(ends.filter(({ own }) => !own.every((said) => TRY_AGAIN_AT_END.test(said))), []);
  assert.deepEqual(named.filter(({ own }) => !own.every((said) => NAMES_CONNECTION.test(said))), []);
  for (const other of ['Tìm vòng kết nối của bạn', 'Không thể kết nối với Portava.', 'تعذّر الاتصال بالخادم.']) assert.equal(NAMES_CONNECTION.test(other), false, other);
});
