/**
 * Names and words in Korean, Chinese and Japanese, for code that was written with Latin ones in mind: there a space parts
 * the words, a letter is a small thing, and the first word of a name is the given name. Here one sign is a syllable or a
 * whole word, a name such as 김민준 or 王小明 has no space, and it begins with the family.
 */
const SIGN = /[\u3041-\u30fa\u30fc-\u30ff\u3400-\u9fff\uac00-\ud7a3\uf900-\ufaff]/;

export const beginsWithSign = (text: string): boolean => SIGN.test(text.trim().normalize('NFC').charAt(0));

/** For the round picture of somebody without one: 김 for 김민준, 王 for 王小明. Its first two signs would be half a name. null for other names. */
export function signOf(name: string): string | null {
  const first = name.trim().replace(/^@/, '').normalize('NFC').charAt(0);
  return SIGN.test(first) ? first : null;
}

/**
 * How much somebody has typed, for a field that waits for a few letters before it asks. A sign says as much as two of them:
 * 다낭 and 岘港 are whole names, "Da" is not.
 */
export const lettersTyped = (text: string): number =>
  [...text.trim().normalize('NFC')].reduce((sum, letter) => sum + (SIGN.test(letter) ? 2 : 1), 0);
