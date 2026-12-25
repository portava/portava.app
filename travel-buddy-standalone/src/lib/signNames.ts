/**
 * Names and words for code that was written with English ones in mind. In Korean, Chinese and Japanese one sign is a syllable
 * or a whole word, a name such as 김민준, 王小明 or 山田太郎 has no space, and it begins with the family. A Thai name begins
 * with the given name, but its first letter can be a vowel that only stands in front of the consonant it belongs to. Spanish,
 * Portuguese and French names have small words inside them: "João da Silva", "María de los Ángeles".
 */
const SIGN = /[\u3041-\u30fa\u30fc-\u30ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff66-\uff9d]/;

export const beginsWithSign = (text: string): boolean => SIGN.test(text.trim().normalize('NFC').charAt(0));

/** The letter that stands for a word: "J" for "joão", ส for เสาวลักษณ์, as Thais shorten it themselves. '' for no word. */
export const letterOf = (word: string): string =>
  ([...word.normalize('NFC').replace(/^[\u0e40-\u0e44](?=[\u0e01-\u0e2e])/, '')][0] ?? '').toUpperCase();

/** The words of a name that have a letter in a round picture: "João", "Silva" for "João da Silva", so that it is JS and not JD. */
export function nameWords(name: string): string[] {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return words.filter((word, at) => at === 0 || at === words.length - 1 || !/^(?:de|del|da|do|das|dos|du|des|la|las|los|le|y|e)$/.test(word));
}

/** For the round picture of somebody without one: 김 for 김민준, 王 for 王小明, ส for สมชาย. The first two signs would be half a name. null for other names. */
export function signOf(name: string): string | null {
  const first = letterOf(name.trim().replace(/^@/, ''));
  return SIGN.test(first) || /[\u0e01-\u0e2e]/.test(first) ? first : null;
}

/**
 * How much somebody has typed, for a field that waits for a few letters before it asks. A sign says as much as two of them:
 * 다낭 and 岘港 are whole names, "Da" is not.
 */
export const lettersTyped = (text: string): number =>
  [...text.trim().normalize('NFC')].reduce((sum, letter) => sum + (SIGN.test(letter) ? 2 : 1), 0);
