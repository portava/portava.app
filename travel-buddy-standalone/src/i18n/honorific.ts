/**
 * Korean and Japanese set a word of respect behind a name, and the texts have it behind the value: "{name}님을 차단했어요",
 * "{name}さんをブロックしました". It belongs to a name. Behind our own words for somebody whose name is not known ("this
 * traveler", "someone") it is wrong, so it goes away there, and in Japanese also behind an @handle. In Korean it stays behind
 * a handle, as people write it: the ending after a name depends on its last sound, which nobody knows for Latin letters.
 */
const HONORIFIC: Readonly<Record<string, string | undefined>> = { ko: '님', ja: 'さん' };

/** Our words that stand in the place of a name. */
const NOBODY = ['common.someone', 'profile.traveler', 'ui.thisTraveler', 'profile.thisUser', 'posts.thisPerson', 'passport.thisTraveler', 'telegraph.aContact', 'trips.yourFriend', 'buddy.somebodyWhoseNameWeCouldNotLoad'];

/** The endings that follow a last sound with a consonant, as 님 has one, and those that follow a vowel. */
const AFTER_VOWEL: Readonly<Record<string, string>> = { 을: '를', 이: '가', 과: '와', 은: '는', 으로: '로' };
const endsInVowel = (word: string): boolean => {
  const sign = word.charCodeAt(word.length - 1) - 0xac00;
  return sign >= 0 && sign < 11172 && sign % 28 === 0;
};

/** The text before its values go in. `ownWord` gives a text of ours in the language of the app. */
export function withoutHonorific(locale: string, template: string, params: Readonly<Record<string, unknown>>, ownWord: (key: string) => unknown): string {
  const honorific = HONORIFIC[locale];
  if (!honorific || !template.includes(`}${honorific}`)) return template;
  return template.replace(new RegExp(`\\{(\\w+)\\}${honorific}(?:(과(?=의)|(?:을|이|과|은|으로)(?![가-힣])))?`, 'g'), (whole, name: string, ending: string | undefined) => {
    const value = String(params[name] ?? '');
    if (!(locale === 'ja' && value.startsWith('@')) && !NOBODY.some((key) => ownWord(key) === value)) return whole;
    return `{${name}}${ending && endsInVowel(value) ? AFTER_VOWEL[ending] : ending ?? ''}`;
  });
}
