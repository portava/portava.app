/** Names that the app gives to something without one: saved in English for everybody, said in the language of each reader. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withoutMarks } from '../../../i18n/index.ts'; import { APP_LOCALES } from '../../../i18n/locales.ts';
import { speaking } from '../../../i18n/testing/speaking.ts';
import { describeTarget, savedTargetName } from '../../../features/map/interaction/longPress.ts';
import { proposeMeetHere } from '../../../features/map/meet/meetHereModel.ts';
import { sentLine, STORY_REPLY } from '../../../features/telegraph/kinds/ownWords.ts';
import { chatNotOpened } from '../../../features/telegraph/sharing/chatNotOpened.ts';
import { OWN_NAMES, shownName } from '../shownPlace.ts';

const sydney = { kind: 'coordinate', lat: -33.868, lng: 151.209 } as const;

test('a checkpoint is sent in English from every phone, and each reader sees their own compass letters', async () => {
  for (const locale of APP_LOCALES) {
    assert.equal(await speaking(locale, () => savedTargetName(sydney)), 'Near 33.87°S, 151.21°E', locale);
    assert.equal(await speaking(locale, () => savedTargetName(null)), 'This spot', locale);
  }
  const seen = () => withoutMarks(describeTarget(sydney));
  assert.equal(seen(), 'Near 33.87°S, 151.21°E');
  assert.equal(await speaking('vi', seen), 'Gần 33.87°N, 151.21°Đ'); // N: nam, south
  assert.equal(await speaking('ar', seen), 'بالقرب من 33.87° جنوبًا، 151.21° شرقًا');
  assert.deepEqual([await speaking('ko', seen), await speaking('zh', seen)], ['남위 33.87°, 동경 151.21° 부근', '南纬 33.87°，东经 151.21° 附近']);
  for (const [name, vi] of [['Near 1.00°N, 2.00°E', 'Gần 1.00°B, 2.00°Đ'], ['Near 1.00°N, 2.00°W', 'Gần 1.00°B, 2.00°T'], ['Near 1.00°S, 2.00°W', 'Gần 1.00°N, 2.00°T']] as const)
    assert.equal(withoutMarks(await speaking('vi', () => shownName(name))), vi);
});

test('a meetup at a bare point is saved as "Dropped pin", whatever the host reads', async () => {
  const place = () => proposeMeetHere({ kind: 'coordinate', lat: 16.05, lng: 108.2 });
  for (const locale of APP_LOCALES) {
    const decision = await speaking(locale, place);
    assert.equal(decision.ok && decision.proposal.title, 'Dropped pin', locale);
  }
});

test('every such name has words in every language, and what somebody wrote stays as it is', async () => {
  const { video, ...others } = OWN_NAMES; // "Video" is the word in Vietnamese too, and "Destination" in French
  assert.equal(await speaking('ar', () => shownName(video)), 'فيديو');
  for (const name of Object.values(others)) {
    assert.equal(shownName(name), name);
    for (const locale of APP_LOCALES.filter((one) => one !== 'en' && !(one === 'fr' && name === OWN_NAMES.destination))) assert.notEqual(await speaking(locale, () => shownName(name)), name, `${locale}: ${name}`);
  }
  for (const own of ['Dinner by the river', 'Near the bridge', 'dropped pin', '', null, undefined, 'constructor'])
    assert.equal(await speaking('vi', () => shownName(own)), own);
});

test('the words around a reply to a story and around a new meetup are sent in English and read in the own language', async () => {
  const read = (body: string) => () => withoutMarks(sentLine(body));
  assert.equal(read(`${STORY_REPLY}Nice view!`)(), 'Replied to your story: Nice view!');
  assert.equal(await speaking('vi', read(`${STORY_REPLY}Nice view!`)), 'Đã trả lời tin của bạn: Nice view!');
  assert.equal(await speaking('vi', read('Meetup: Dinner\nHoi An')), 'Buổi gặp mặt: Dinner\nHoi An');
  assert.equal(await speaking('vi', read('See you there')), 'See you there');
});

test('who takes requests only is told apart also by a server that sends no reasons yet', () => {
  const told = (more: object) => chatNotOpened({ errorKind: 'forbidden', ...more } as Parameters<typeof chatNotOpened>[0]);
  const request = told({ reason: 'message_request_required', message: 'anything' });
  assert.match(request, /takes a message request/);
  assert.equal(told({ message: 'Send a message request first via /api/messages' }), request);
  assert.notEqual(told({ message: 'Not allowed' }), request);
});
