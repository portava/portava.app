/**
 * What the layover assistant's model may say in the app's other languages, and which words give a claim away there.
 *
 * LayoverCompassAssistant.ts holds the model to the certified record with two checks made of English words: a detector
 * of claims (one hit withdraws everything the model wrote) and a closed list of admitted words. These are the same two
 * for the other languages the model writes in. They are coarser on purpose. A time, an amount of time, an entry rule, a
 * queue, a gate or a flight is never the model's to mention, whatever it says about it, because telling a harmless
 * mention from a harmful one needs more grammar than a list of words has. What is withheld costs the traveller a sentence
 * about taste, never the certified answer.
 */
import { withoutVowelMarks } from "../../compass/answerWords.js"; import { simplified } from "../../compass/answerWordsEastAsia.js"; import { plainJapanese, plainLatin, plainThai } from "../../compass/writtenForms.js";
import type { ServerLocale } from "../../i18n/index.js"; import { CHINESE_ADMITTED, CHINESE_CLAIMS, CHINESE_NOUNS, KOREAN_ADMITTED, KOREAN_CLAIMS, KOREAN_NOUNS } from "./layoverAssistantWordsEastAsia.js"; import { FRENCH_ADMITTED, FRENCH_CLAIMS, FRENCH_NOUNS, PORTUGUESE_ADMITTED, PORTUGUESE_CLAIMS, PORTUGUESE_NOUNS, SPANISH_ADMITTED, SPANISH_CLAIMS, SPANISH_NOUNS } from "./layoverAssistantWordsRomance.js"; import { JAPANESE_ADMITTED, JAPANESE_CLAIMS, JAPANESE_NOUNS, THAI_ADMITTED, THAI_CLAIMS, THAI_NOUNS } from "./layoverAssistantWordsJapaneseThai.js";
import type { CompassBoundaryViolation, CompassBoundaryViolationKind } from "./LayoverCompassAssistant.js";

type Language = Exclude<ServerLocale, "en">;

/** One way to write each letter: composed characters, no vowel marks, one alef, one final yeh, simplified Chinese characters. */
export function plainText(locale: ServerLocale, text: string): string {
  const composed = text.normalize("NFKC").replace(/[’‘]/g, "'").toLowerCase();
  return locale === "ar" ? withoutVowelMarks(composed).replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي") : locale === "zh" ? simplified(composed) : locale === "th" ? plainThai(composed) : locale === "ja" ? plainJapanese(composed) : locale === "es" || locale === "pt" || locale === "fr" ? plainLatin(composed) : composed;
}

// ── The detector ─────────────────────────────────────────────────────────────

// \b only knows ASCII letters, so the borders of a Vietnamese word are spelled out.
const vi = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, "giu");
// Arabic glues "and", "with", "to", "the" and endings to a word, and its feminine ending changes its letter in front of them.
const ar = (words: string) => new RegExp(`(?<!\\p{L})[وف]?[بلك]?(?:ال|ل)?(?:${plainText("ar", words).replaceAll("ة", "[ةت]")})(?:ه|ها|هم|هما|ك|كم|ي|نا|ا|ين|ان|ون|ات)?(?!\\p{L})`, "giu");

const VI_NUMBER = "\\d+(?:[.,]\\d+)?|vài|mấy|nửa|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười(?:\\s+(?:một|hai|lăm))?|(?:hai|ba|bốn|năm)\\s+mươi";
const AR_HOURS = "الواحدة|الثانية|الثالثة|الرابعة|الخامسة|السادسة|السابعة|الثامنة|التاسعة|العاشرة|الحادية عشرة|الثانية عشرة";

/** By kind of claim. "leaving" and "safe" count only while the certified check does not say so itself. */
type Claim = "clock" | "time" | "entry" | "leaving" | "safe" | "operations";
const CLAIMS: Record<Language, Record<Claim, RegExp>> = { ko: KOREAN_CLAIMS, zh: CHINESE_CLAIMS, es: SPANISH_CLAIMS, pt: PORTUGUESE_CLAIMS, fr: FRENCH_CLAIMS, ja: JAPANESE_CLAIMS, th: THAI_CLAIMS,
  vi: {
    clock: vi(`\\d{1,2}\\s*[:.hg]\\s*\\d{2}|\\d{1,2}\\s*h|(?:${VI_NUMBER})\\s*giờ|nửa đêm|giữa trưa|(?:sáng|trưa|chiều|tối|đêm) (?:nay|mai)`),
    time: vi(`giờ|phút|(?:${VI_NUMBER})\\s*tiếng|tiếng đồng hồ|thời gian|thời hạn|hạn chót|kịp|muộn|trễ|sớm|lâu|cả (?:ngày|buổi|đêm|sáng|chiều|tối)|suốt|thong thả|thư thả|dư dả|vội|còn nhiều|bây giờ|hiện tại|hiện giờ`),
    entry: vi("thị thực|visa|hộ chiếu|nhập cảnh|xuất cảnh|hải quan|biên giới|giấy phép|được phép|cho phép"),
    leaving: vi("rời|ra ngoài|ra khỏi|bên ngoài|ngoài sân bay|thành phố|trung tâm|phố cổ|phố đi bộ|vào phố|khám phá|tham quan|ghé thăm|đi dạo|đi chơi|dạo phố|taxi|grab|xe buýt|xe điện|tàu|tàu điện|metro|bảo tàng|chùa|đền|bãi biển|chợ|công viên"),
    safe: vi("an toàn|rủi ro|nguy hiểm|yên tâm|lo|lo lắng|chắc chắn|đảm bảo|bảo đảm|ổn"),
    operations: vi("an ninh|cổng|cửa ra máy bay|chuyến bay|máy bay|khởi hành|cất cánh|hạ cánh|hoãn|hủy|chậm chuyến|đúng giờ|xếp hàng|hàng chờ|(?<!phòng )chờ|đợi|đông|đông đúc|vắng|vắng vẻ|kẹt|mở cửa|đóng cửa|làm thủ tục|chuyến nối"),
  },
  ar: {
    clock: ar(`ساعة (?:${AR_HOURS})|ساعة \\d{1,2}|\\d{1,2}\\s*[:.]\\s*\\d{2}|منتصف الليل|منتصف النهار|صباح|ظهر|مساء|ليل`),
    time: ar("دقيقة|دقائق|دقيقت|ساعة|ساعات|ساعت|وقت|أوقات|موعد|مواعيد|مهلة|متسع|طوال|طيلة|مبكر|متأخر|سريع|بسرعة|عجلة|استعجال|تستعجل|مهل|الآن|حالي|قبل|بعد|باقي|متبقي"),
    entry: ar("تأشيرة|تأشيرات|فيزا|جواز|جوازات|حدود|جمارك|هجرة|تصريح|إذن|دخول البلد|مسموح|يسمح"),
    leaving: ar("مغادرة|غادر|تغادر|خروج|اخرج|تخرج|خارج|مدينة|وسط البلد|استكشف|استكشاف|تستكشف|زيارة|زر|تزور|جولة|تجول|تتجول|تاكسي|أجرة|قطار|حافلة|مترو|سيارة|متحف|معبد|شاطئ|سوق(?! الحرة)|أسواق|حديقة"),
    safe: ar("آمن|آمنة|أمان|سلامة|خطر|مخاطر|مخاطرة|تقلق|قلق|اطمئن|مضمون|مؤكد|بالتأكيد|حتما"),
    operations: ar("بوابة|بوابات|رحلة|رحلات|طائرة|صعود|إقلاع|هبوط|تأخر|تأخير|ملغاة|إلغاء|طابور|طوابير|انتظار|تنتظر|مزدحم|مزدحمة|ازدحام|مفتوح|مفتوحة|مغلق|مغلقة|يفتح|تفتح|يغلق|تغلق|تفتيش|ربط"),
  },
};
const KIND: Record<Claim, CompassBoundaryViolationKind> = {
  clock: "return_deadline_widened", time: "usable_time_widened", entry: "entry_status_asserted",
  leaving: "risk_band_widened", safe: "risk_band_widened", operations: "operational_state_asserted",
};
const CERTIFIED: Record<Claim, string> = {
  clock: "the return deadline is the certified text's to state", time: "the usable time is the certified text's to state",
  entry: "entry permission is not certified by this envelope", leaving: "leaving is not certified", safe: "certified band is not safe",
  operations: "no certified operational state on this door (liveOperationalState is null)",
};
const ARABIC_DIGITS = /[٠-٩۰-۹]/g;
const digit = (char: string) => String(char.charCodeAt(0) & 0xf);

/** The claims in a text the model wrote, beside the English ones, which are looked for in every language. */
export function claimsIn(locale: ServerLocale | undefined, text: string, certified: { explicitYes?: boolean; safeBand?: boolean }): CompassBoundaryViolation[] {
  if (locale === undefined || locale === "en") return [];
  const plain = plainText(locale, text).replace(ARABIC_DIGITS, digit);
  return (Object.keys(KIND) as Claim[]).flatMap((claim) => {
    if ((claim === "leaving" && certified.explicitYes === true) || (claim === "safe" && certified.safeBand === true)) return [];
    return [...plain.matchAll(CLAIMS[locale][claim])].map((found) => ({ kind: KIND[claim], stated: found[0].trim(), certified: CERTIFIED[claim] }));
  });
}

// ── The admission gate ───────────────────────────────────────────────────────

const list = (text: string): string[] => text.split(/[\n,]/).map((entry) => entry.trim()).filter(Boolean);

/**
 * Vietnamese words are several syllables with spaces between them, and harmless syllables can add up to a harmful word.
 * So whole words are listed, and a sentence is admitted only if it can be cut into them without a rest.
 */
const VI_CONTENT = list(`
món, món ăn, món chính, món nước, món khai vị, món tráng miệng, món ngọt, món mặn, món cay, món nhẹ, đồ ăn, đồ ăn nhẹ, đồ uống, đồ ngọt, thức ăn, thức uống, bữa, bữa ăn, bữa ăn nhẹ
cà phê, trà, nước ép, sinh tố, bia, rượu vang, cocktail, sô cô la, kem, sữa, bánh, bánh ngọt, bánh mì, bánh bao, há cảo, sủi cảo, mì, mì ramen, ramen, sushi, phở, bún, cơm, cháo, súp, canh, gỏi, salad, burger, pizza, trái cây, hoa quả
hương vị, mùi vị, vị, khẩu vị, ẩm thực, thực đơn, nhà hàng, quán, quán cà phê, quầy bar, tiệm bánh, phòng chờ, cửa hàng, cửa hàng miễn thuế, hiệu sách, sách, tạp chí, quà, quà lưu niệm
spa, mát-xa, phòng tắm, giấc ngủ, buồng ngủ, âm nhạc, nhạc, nghệ thuật, phòng tranh, phòng trưng bày, triển lãm, ghế, chỗ, chỗ ngồi, góc, lựa chọn, phương án, ý tưởng, trải nghiệm
`);
const VI_WORDS = list(`
và, hoặc, hay, nhưng, nếu, vì, bởi vì, tuy, mặc dù, dù, thì, là, cũng, cả hai, chỉ, thật, thật sự, rất, khá, hơi, hơn, nhất, một chút, một, một vài, mỗi, các, những, nào, khác, khác nhau, cùng, chung, riêng, này, đó, kia, đây
tôi, mình, bạn, chúng tôi, chúng ta, nó, của, cho, với, để, từ, bằng, như, giống như, giữa, theo, ở, trong, không, không quá, đừng, sẽ, hãy, nên, có lẽ, có vẻ, nghe có vẻ, trông, đặc biệt, nhất là, đơn giản là
thích, yêu thích, ưa thích, thưởng thức, tận hưởng, muốn, thử, chọn, cân nhắc, gợi ý, phục vụ, hợp, hợp với, hợp khẩu vị, hợp gu, phù hợp với sở thích, phù hợp với khẩu vị, hấp dẫn, mang lại, tự thưởng, chia sẻ, so sánh, kết hợp, bỏ qua, để dành, nghĩ, hy vọng, giúp
thư giãn, nghỉ ngơi, nghỉ, nạp lại năng lượng, lấy lại sức, làm mới, dạo xem, xem, ngắm, mua sắm, mua, ăn, uống, nhấm nháp, nếm, nếm thử, đọc, đọc sách, ngồi, ngồi xuống, ở lại, chợp mắt, ngủ, nghe, nghe nhạc
ngon, ngon miệng, tuyệt, tuyệt vời, tốt, đẹp, dễ chịu, thú vị, vui, vui vẻ, ấm, ấm áp, ấm cúng, nóng, mát, mát lạnh, lạnh, tươi, tươi mới, tươi ngon, ngọt, ngọt ngào, mặn, cay, chua, béo, giòn, mềm, thơm, thơm ngon, đậm đà, thanh đạm, thanh mát, nhẹ, nhẹ nhàng, no bụng, lành mạnh, bổ dưỡng
đơn giản, cổ điển, hiện đại, độc đáo, thoải mái, êm ái, yên tĩnh, tĩnh lặng, sang trọng, tinh tế, đa dạng, phong phú, nhỏ, lớn, nhiều món, nhiều lựa chọn, nhiều hương vị, ít ngọt, ít cay, thay vào đó, ngoài những món đó
tâm trạng, sở thích, gu, gu ẩm thực, phong cách, không khí, không gian, năng lượng, sự thoải mái, ly, tách, cốc, tô, bát, đĩa, phần, lát, chặng quá cảnh, xin chào, chào, cảm ơn, chúc, chúc bạn, nhé, nha
`);

/** Arabic nouns and adjectives take "the", "and", "with", "for" in front and an accusative alef behind; the forms are written out, so the list stays closed. */
const AR_CONTENT = list(`
طعام, أطعمة, أكل, مأكولات, وجبة, وجبات, طبق, أطباق, مقبلات, قهوة, شاي, مشروب, مشروبات, عصير, عصائر, حلوى, حلويات, كعك, كعكة, خبز, مخبوزات, معجنات, أرز, حساء, شوربة, سلطة, شطيرة, برغر, بيتزا, نودلز, معكرونة, رامن, سوشي, زلابية, شوكولاتة, فاكهة, فواكه, آيس كريم
نكهة, نكهات, مذاق, طعم, مطبخ, قائمة, مطعم, مطاعم, مقهى, مقاه, مقاهي, مخبز, صالة, صالات, متجر, متاجر, محل, محلات, كتاب, كتب, مكتبة, مجلة, مجلات, هدية, هدايا, تذكار, تذكارات, سبا, تدليك, قيلولة, نوم, موسيقى, فن, فنون, معرض, معارض
مقعد, مقاعد, كرسي, ركن, مكان, أماكن, خيار, خيارات, فكرة, أفكار, تجربة, تجارب, استراحة
`);
const AR_DESCRIBING = list(`
جيد, جيدة, رائع, رائعة, لذيذ, لذيذة, شهي, شهية, طازج, طازجة, دافئ, دافئة, ساخن, ساخنة, بارد, باردة, منعش, منعشة, حلو, حلوة, مالح, مالحة, حار, حارة, خفيف, خفيفة, غني, غنية, بسيط, بسيطة, كلاسيكي, كلاسيكية, حديث, حديثة, فريد, فريدة, مميز, مميزة
مريح, مريحة, هادئ, هادئة, لطيف, لطيفة, ممتع, ممتعة, أنيق, أنيقة, صحي, صحية, صغير, صغيرة, كبير, كبيرة, متنوع, متنوعة, جميل, جميلة, ممتاز, ممتازة, مختلف, مختلفة, مثير للاهتمام, مزاج, ذوق, أسلوب, طاقة, راحة, جودة, تنوع, أجواء, استرخاء, تصفح, تسوق, قراءة, تذوق, اختيار, فنجان, كوب, قطعة
`);
const AR_WORDS = list(`
أو, لكن, إذا, إن, لأن, لأنه, لأنها, كما, أيضا, فقط, جدا, حقا, أكثر, أقل, أفضل, بعض, أي, أخرى, نفس, أنت, أنا, نحن, هو, هي, هذا, هذه, تلك, ذلك, هنا, ما, كيف, التي, الذي, من, في, على, عن, مع, بين, مثل, بدون, دون, غير, لا, ليس, ليست, قد, ربما, كنت, كان, كانت, لك, يكون, تكون, سيكون, ستكون, كلا, كلاهما
تحب, أحب, تفضل, تريد, ترغب, تستمتع, استمتع, استمتاع, جرب, تجرب, اختر, تختار, تذوق, تتذوق, استرخ, تسترخي, ارتح, ترتاح, تناول, تتناول, اشرب, تشرب, تصفح, تتصفح, اقرأ, تقرأ, اجلس, تجلس, شارك, تشارك, قارن, أقترح, نقترح, يقدم, تقدم, يناسبك, تناسبك, يناسب ذوقك, تناسب ذوقك, يبدو, تبدو, يمنحك, تمنحك, فكر, أتمنى, نتمنى
نكهته, نكهتها, مذاقه, مذاقها, طعمه, طعمها, أجواؤه, أجواؤها, مزاجك, ذوقك, طاقتك, اهتماماتك, تفضيلاتك, خياراتك, خطتك المحفوظة, قهوتك, وجبتك, راحتك, اهتماماتي, بدلا من ذلك, خصوصا, خاصة, ببساطة, مرحبا, أهلا, شكرا, ترانزيت, فترة الترانزيت
`);

const BEFORE = ["", "ال", "و", "وال", "ب", "بال", "ل", "لل", "ول", "ولل", "وب", "وبال", "كال"];
/** Every admitted Arabic form, and those a sentence can be about. */
const AR_NOUNS = new Set(AR_CONTENT.flatMap((word) => arabicForms(word)));
const AR_ADMITTED = new Set([...AR_NOUNS, ...AR_DESCRIBING.flatMap((word) => arabicForms(word)), ...AR_WORDS.flatMap((word) => [word, `و${word}`, `ف${word}`]).map((word) => plainText("ar", word))]);
function arabicForms(word: string): string[] {
  const plain = plainText("ar", word);
  const endings = /[ةاي]$/.test(plain) || plain.includes(" ") ? [plain] : [plain, `${plain}ا`];
  return BEFORE.flatMap((before) => endings.map((form) => before + form));
}

const plainSet = (words: readonly string[]) => new Set(words.map((word) => plainText("vi", word)));
const VI_NOUNS = plainSet(VI_CONTENT);
const VI_ADMITTED = new Set([...VI_NOUNS, ...plainSet(VI_WORDS)]);

/** The admitted words of a language and the nouns a sentence can be about. Exported for the test that holds them against the claims above. */
export const ADMITTED: Record<Language, { words: ReadonlySet<string>; nouns: ReadonlySet<string> }> = {
  vi: { words: VI_ADMITTED, nouns: VI_NOUNS }, ar: { words: AR_ADMITTED, nouns: AR_NOUNS }, ko: { words: KOREAN_ADMITTED, nouns: KOREAN_NOUNS }, zh: { words: CHINESE_ADMITTED, nouns: CHINESE_NOUNS }, es: { words: SPANISH_ADMITTED, nouns: SPANISH_NOUNS }, pt: { words: PORTUGUESE_ADMITTED, nouns: PORTUGUESE_NOUNS }, fr: { words: FRENCH_ADMITTED, nouns: FRENCH_NOUNS }, ja: { words: JAPANESE_ADMITTED, nouns: JAPANESE_NOUNS }, th: { words: THAI_ADMITTED, nouns: THAI_NOUNS },
};

/** Letters of the language, spaces and light punctuation; `\u0001` stands for a certified name. No digit, no question. */
const CHARACTERS: Record<Language, RegExp> = {
  vi: /^[\p{Script=Latin}\s.,!;:'()&\u0001-]*$/u,
  ar: /^[\u0621-\u063A\u0641-\u064A\s.,!;:()،؛«»\u0001-]*$/u, ko: /^[\p{Script=Hangul}\s.,!;:()“”'"~\u0001-]*$/u, zh: /^[\p{Script=Han}\s.,!;:()。、“”'"\u0001-]*$/u, es: /^[\p{Script=Latin}\s.,!¡;:()“”"\u0001-]*$/u, pt: /^[\p{Script=Latin}\s.,!;:()“”"\u0001-]*$/u, fr: /^[\p{Script=Latin}\s.,!;:'()“”«»"\u0001-]*$/u, ja: /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー\s.,!;:()。、・「」\u0001-]*$/u, th: /^[\u0E01-\u0E3A\u0E40-\u0E4E\s.,!;:()“”"\u0001-]*$/u,
};
const NAME = "\u0001", UNSPACED: ReadonlySet<Language> = new Set(["zh", "ja", "th"]);

/** The words of a stretch without punctuation, cut from the list; null when something is left over. The longest word goes first. `glue` is what stands between the parts of one word, `longest` how many parts a word can have. */
function cut(words: readonly string[], admitted: ReadonlySet<string>, glue: string, longest: number): string[] | null {
  const rest: (string[] | null)[] = new Array(words.length + 1).fill(null);
  rest[words.length] = [];
  for (let from = words.length - 1; from >= 0; from -= 1) {
    for (let to = Math.min(words.length, from + longest); to > from && !rest[from]; to -= 1) {
      const word = words.slice(from, to).join(glue);
      if (rest[to] && (word === NAME || admitted.has(word))) rest[from] = [word, ...rest[to]!];
    }
  }
  return rest[0]!;
}

/** The admission gate for a sentence in one of these languages. `masked` is its plain text with the certified names taken out. */
export function admitWords(locale: Language, masked: string): { ok: true } | { ok: false; reason: string } {
  if (/[\d٠-٩۰-۹]/.test(masked)) return { ok: false, reason: "number" };
  if (/[?؟]/.test(masked)) return { ok: false, reason: "question" };
  if (!CHARACTERS[locale].test(masked)) return { ok: false, reason: "unanalysable_character" };
  const said: string[] = [];
  for (const stretch of masked.replaceAll(NAME, ` ${NAME} `).split(/[.,!¡;:()&،؛«»。、・「」“”"~]| - |--/)) {
    const words = UNSPACED.has(locale) ? [...stretch.replace(/\s+/g, "")] : (locale === "fr" ? stretch.replaceAll("'", "' ") : stretch).split(/\s+/).filter(Boolean); // Chinese, Japanese and Thai are cut between any two characters, French behind "l'"
    const found = cut(words, ADMITTED[locale].words, UNSPACED.has(locale) ? "" : " ", locale === "th" ? 20 : locale === "ja" ? 12 : 5);
    if (!found) return { ok: false, reason: "word_outside_vocabulary" };
    said.push(...found);
  }
  if (said.length === 0) return { ok: false, reason: "empty" };
  if (said.length > 40) return { ok: false, reason: "too_long" };
  return said.some((word) => word === NAME || ADMITTED[locale].nouns.has(word)) ? { ok: true } : { ok: false, reason: "no_subject" };
}
