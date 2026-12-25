/**
 * Several things typed into one field. What parts them is the comma of the keyboard: "," or "،", "，" and "、".
 *
 * Thai needs no comma: a space there does not part words but phrases, so "ร้านกาแฟ วิวสวย" are two tags. Such a space counts
 * where the whole text has no comma, between two Thai letters, and not before ๆ, which repeats the word in front of it.
 *
 * "And" can be a part of one thing ("bacon and eggs", "Trinidad y Tobago"), so it only parts what is `known` on each side:
 * "inglés y francés", 英語と日本語.
 */
const COMMAS = /[,،、，､]/;
const THAI_SPACE = /([\u0e01-\u0e4e])\s+(?:และ\s*)?(?=[\u0e01-\u0e45])/g;
const AND = /\s+(?:and|y|e|et|và|و)\s+|\s*(?:[&/+／・]|と|や|및|和|และ|กับ)\s*/i;

export function splitTyped(text: string, known: (one: string) => boolean = () => false): string[] {
  if (known(text)) return [text.trim()];
  return (COMMAS.test(text) ? text : text.replace(THAI_SPACE, '$1,')).split(COMMAS).map((part) => part.trim()).filter(Boolean).flatMap((part) => {
    if (known(part)) return [part];
    return [AND, /\s+/].map((between) => part.split(between)).find((pieces) => pieces.length > 1 && pieces.every(known)) ?? [part];
  });
}
