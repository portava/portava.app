/**
 * What somebody wants to have on the plan, out of the request itself, in the languages of the app beside English
 * (planTitleFrom in routes/telegraphCommands.ts): "Thêm sushi với Aya vào kế hoạch của tôi" is "sushi với Aya".
 *
 * The person sees the title in a form and can change it. So a request that is written in another way keeps all of its
 * words, and nothing in here guesses.
 */
const raw = String.raw;
/** What stands in front of the thing, and what stands behind it. */
type Around = readonly [front: RegExp, behind: RegExp];
const around = (front: string, behind: string): Around => [new RegExp(`^(?:${front})`, "iu"), new RegExp(raw`(?:${behind})\s*[.!。！]*$`, "iu")];

const KOREAN_PLAN = raw`(?:(?:내|제|우리)\s*)?(?:여행\s*)?(?:계획|일정|플랜)(?:표)?에\s*`;
const JAPANESE_PLAN = raw`(?:(?:私|自分|みんな|私たち)の\s*)?(?:旅行?の?\s*)?(?:予定|プラン|日程|旅程|計画)(?:表)?(?:に|へ)\s*`;
const CHINESE_PLAN = raw`(?:我的|我们的|我們的)?(?:旅行|旅程)?(?:计划|計劃|行程|日程)(?:里|裡|中|上)?`;

const LANGUAGES: readonly Around[] = [
  // Vietnamese
  around(raw`(?:(?:hãy|làm ơn|vui lòng|giúp tôi)\s+)?thêm(?!\p{L})\s*`, raw`(?:^|\s+)(?:vào|vô)\s+(?:kế hoạch|lịch trình|chuyến đi)(?:\s+(?:chuyến đi|du lịch))?(?:\s+của\s+(?:tôi|mình|chúng tôi|chúng ta))?`),
  // Arabic
  around(raw`(?:من فضلك\s+)?(?:أضيفوا|أضيفي|أضف|اضف|إضافة)(?!\p{L})\s*`, raw`(?:^|\s+)(?:إلى|الى)\s+(?:خطتي|خطتنا|خطة الرحلة|خطة رحلتي|خطة رحلتنا|الخطة|جدول الرحلة|الجدول)`),
  // Korean and Japanese put the plan in front of the thing or behind it, and the asking at the end
  around(KOREAN_PLAN, raw`(?:(?<=[가-힣]{2})[을를]|(?<=[^가-힣\s])[을를])?\s*(?:${KOREAN_PLAN})?(?:추가|넣)(?:하기|해\s*주세요|해\s*줘|해줘|해|어\s*주세요|어\s*줘|기)?`),
  around(JAPANESE_PLAN, raw`\s*(?:を\s*)?(?:${JAPANESE_PLAN})?(?:(?:追加|登録)(?:して|する|したい)?|入れて|入れる|加えて|加える)(?:ください|下さい|ほしい|おいて)?`),
  // Chinese: "把寿司加到计划里" and "添加寿司到计划"
  around(raw`(?:请|請|帮我|幫我|麻烦)*\s*(?:把|将|將|添加|加入|增加)?\s*`, raw`\s*(?:(?:添加|加入|加|放|放入|安排)?(?:到|进|進)|加入)\s*${CHINESE_PLAN}`),
  // Spanish, Portuguese and French
  around(raw`(?:por favor,?\s+)?(?:añade|añadir(?:l[oa]s?)?|añádel[oa]s?|agrega|agregar(?:l[oa]s?)?|agrégal[oa]s?|agregá|incluye|incluir|pon|poner)(?!\p{L})\s*`, raw`(?:^|\s+)(?:al|a\s+(?:mi|nuestro|la|el)|en\s+(?:mi|nuestro|la|el))\s+(?:plan|itinerario|agenda|programa)(?:\s+(?:de|del)\s+viaje)?`),
  around(raw`(?:por favor,?\s+)?(?:adiciona|adicione|adicionar|acrescenta|acrescente|acrescentar|inclua|incluir|coloca|coloque|colocar)(?!\p{L})\s*`, raw`(?:^|\s+)(?:ao|à|no|na)\s+(?:(?:meu|nosso|minha|nossa)\s+)?(?:plano|roteiro|itinerário|programação|agenda)(?:\s+(?:da|de)\s+viagem)?`),
  around(raw`(?:s['’]il (?:te|vous) pla[iî]t,?\s+)?(?:ajoute|ajoutez|ajouter|rajoute|mets|mettre)(?!\p{L})\s*`, raw`(?:^|\s+)(?:au|dans|à)\s+(?:(?:mon|notre|le|la|l['’])\s*)?(?:programme|plan|planning|itinéraire|agenda)(?:\s+(?:de|du)\s+voyage)?`),
  // Thai
  around(raw`(?:ช่วย|กรุณา)?(?:เพิ่ม|ใส่)\s*`, raw`\s*(?:ลงใน|เข้าใน|ไว้ใน|ลง|เข้า|ใน)\s*(?:แผนการเดินทาง|แผนเที่ยว|แผน|แพลนเที่ยว|แพลน|ทริป|กำหนดการ)(?:ของ(?:ฉัน|เรา|ผม|พวกเรา))?(?:ให้หน่อย|ให้ที|หน่อย|ด้วย|นะ|ครับ|ค่ะ|คะ)*`),
];

/** What is left of a request in one of these languages, "" for "Thêm vào kế hoạch"; null when it does not say "to my plan" in any of them. */
export function planTitleInOtherLanguages(text: string): string | null {
  const said = text.normalize("NFC").trim();
  for (const [front, behind] of LANGUAGES) {
    const short = said.replace(behind, "");
    if (short !== said) return short.replace(front, "").trim();
  }
  return null;
}
