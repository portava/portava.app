/** "님" and "さん" belong behind a name, not behind our own words for somebody whose name is not known. */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { setActiveLocale, tr } from '../core.ts';
import { ko } from '../catalogs/ko/index.ts';
import { withoutHonorific } from '../honorific.ts';

afterEach(() => setActiveLocale('en', null));

describe('the word of respect behind a name', () => {
  it('stands in Korean behind a name and a handle, and not behind "this traveler"', () => {
    setActiveLocale('ko', ko);
    assert.equal(tr('ui.blocked', { name: 'Lan' }), 'Lan님을 차단했어요');
    assert.equal(tr('ui.blocked', { name: '@lan' }), '@lan님을 차단했어요');
    assert.equal(tr('ui.blocked', { name: tr('ui.thisTraveler') }), '이 여행자를 차단했어요');
    assert.equal(tr('passport.helpMeMakePlanDoSomething', { name: tr('passport.thisTraveler') }), '이 여행자와 함께 할 일을 계획하도록 도와주세요.');
    assert.equal(tr('trips.hasBeenInvitedTrip', { name: tr('trips.yourFriend') }), '친구를 여행에 초대했어요');
    assert.equal(tr('buddy.withPersonOnDay', { name: tr('buddy.somebodyWhoseNameWeCouldNotLoad'), day: '12월 25일' }), '12월 25일 이름을 불러오지 못한 사람과의');
    assert.equal(tr('safety.yourChatEndEndEncrypted', { peerName: 'Lan' }), 'Lan님과의 채팅은 종단간 암호화되어 있어요.');
    assert.equal(tr('safety.yourChatEndEndEncrypted', { peerName: tr('common.someone') }), '여행자와의 채팅은 종단간 암호화되어 있어요.');
    assert.equal(tr('profile.unblockTheyWillAbleFollowSendMessages', { name: tr('profile.thisUser') }).slice(0, 14), '이 사용자의 차단을 해제할');
  });

  it('keeps the ending that fits a word with a consonant at its end', () => {
    const say = (text: string) => withoutHonorific('ko', text, { name: '이 사람' }, () => '이 사람');
    assert.deepEqual(['{name}님이 보냄', '{name}님을 차단', '{name}님에게', '{name}님'].map(say), ['{name}이 보냄', '{name}을 차단', '{name}에게', '{name}']);
  });

  it('stands in Japanese behind a name only', () => {
    const say = (name: string) => withoutHonorific('ja', '{name}さんをフォロー', { name }, (key) => (key === 'ui.thisTraveler' ? 'この旅行者' : undefined));
    assert.deepEqual(['Lan', '@lan', 'この旅行者'].map(say), ['{name}さんをフォロー', '{name}をフォロー', '{name}をフォロー']);
  });

  it('changes nothing in a language without one', () => {
    assert.equal(withoutHonorific('vi', '{name}님을', { name: 'x' }, () => 'x'), '{name}님을');
  });
});
