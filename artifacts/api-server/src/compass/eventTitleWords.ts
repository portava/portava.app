/**
 * What the title of a new event says it is about, in the app's other languages: the words beside the English ones in
 * routes/compass.ts CATEGORY_KEYWORDS, by the same categories. A title can mix languages, so all of them are looked for.
 */
import { withoutVowelMarks } from "./answerWords.js"; import { simplified } from "./answerWordsEastAsia.js"; import { CHINESE, KOREAN } from "./eventTitleWordsEastAsia.js"; import { JAPANESE, THAI } from "./eventTitleWordsJapaneseThai.js"; import { inRomance } from "./eventTitleWordsRomance.js"; import { isRomance, plainJapanese, plainThai } from "./writtenForms.js";

const VIETNAMESE: Record<string, string> = {
  "Hiking": "leo núi|đi bộ đường dài|đi rừng|cắm trại|thác|núi",
  "Beach & Water": "biển|lướt sóng|bơi|lặn|đảo|chèo thuyền|chèo sup|du thuyền",
  "Food & Drinks": "đi ăn tối|đi ăn|ăn tối|ăn trưa|ăn sáng|ăn|ẩm thực|nhà hàng|cà phê|rượu vang|bia|lẩu|nướng|phở|bánh|món|hải sản|trà",
  "Nightlife": "nhậu|quán bar|hộp đêm|quẩy|tiệc|khiêu vũ|nhảy|về đêm",
  "Music": "nhạc|nhạc sống|hòa nhạc|ca nhạc|hát|lễ hội",
  "Culture": "bảo tàng|triển lãm|nghệ thuật|văn hóa|lịch sử|di sản|di tích|chùa|đền|nhà thờ|phố cổ|trung thu|tết|làng nghề|thủ công|gốm",
  "Sports": "thể thao|bóng đá|đá bóng|đá banh|bóng rổ|bóng chuyền|chạy bộ|chạy|đạp xe|tập gym|quần vợt|cầu lông",
  "Photography": "chụp ảnh|chụp hình|nhiếp ảnh|săn ảnh|săn mây|hoàng hôn|bình minh",
  "Adventure": "phiêu lưu|mạo hiểm|dù lượn|nhảy dù|đu dây|hang động|thám hiểm|vượt thác",
  "Wellness": "thiền|mát xa|thư giãn|chăm sóc sức khỏe|nghỉ dưỡng",
  "Social": "gặp mặt|giao lưu|kết bạn|làm quen|trao đổi ngôn ngữ|họp mặt|cộng đồng",
  "Shopping": "mua sắm|chợ|đồ cũ|trung tâm thương mại",
  "Nature": "thiên nhiên|rừng|vườn|công viên|dã ngoại|ngắm chim",
};

const ARABIC: Record<string, string> = {
  "Hiking": "تسلق|جبل|جبال|مشي|شلال|شلالات|قمة|تخييم",
  "Beach & Water": "شاطئ|شواطئ|بحر|سباحة|غوص|جزيرة|قارب|ركوب الأمواج",
  "Food & Drinks": "عشاء|غداء|فطور|إفطار|طعام|أكل|مطعم|مقهى|قهوة|طبخ|شواء|حلويات|مأكولات|تذوق",
  "Nightlife": "سهرة|حفلة|رقص|كاريوكي",
  "Music": "موسيقى|موسيقي|موسيقية|غناء|عزف|أغاني|مهرجان",
  "Culture": "متحف|معرض|فن|فنون|ثقافة|ثقافية|تاريخ|تاريخية|تراث|معبد|كنيسة|مسجد|جولة|حرف",
  "Sports": "رياضة|رياضي|كرة|مباراة|سباق|جري|ركض|دراجة|دراجات|ماراثون|تنس|لياقة",
  "Photography": "تصوير|صور|غروب|شروق",
  "Adventure": "مغامرة|مغامرات|قفز|طيران شراعي|كهف|كهوف",
  "Wellness": "يوغا|تأمل|سبا|مساج|استرخاء|عافية",
  "Social": "لقاء|تعارف|تبادل لغوي|دردشة",
  "Shopping": "تسوق|سوق|أسواق|بازار",
  "Nature": "طبيعة|غابة|حديقة|نزهة|طيور|حياة برية",
};

const vi = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, "giu");
// Arabic glues "and", "in", "for" and "the" to the front of a word.
const ar = (words: string) => new RegExp(`(?<!\\p{L})[وف]?[بلك]?(?:ال|ل)?(?:${words})(?!\\p{L})`, "gu");
const patterns = new Map(Object.keys(VIETNAMESE).map((category) => [category, [vi(VIETNAMESE[category]!), ar(ARABIC[category]!), new RegExp(KOREAN[category]!, "gu"), new RegExp(CHINESE[category]!, "giu")]])), unspaced = new Map(Object.keys(VIETNAMESE).map((category) => [category, { ja: new RegExp(JAPANESE[category]!, "gu"), th: new RegExp(THAI[category]!, "gu") }])), KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;

/**
 * How much of the title is about `category`: the length of its words, as the English ones are counted. `english` are
 * the beginnings of words. Inside a word they mean nothing here: "Trung" has "run" in it.
 */
export function eventTitleScore(title: string, category: string, english: readonly string[]): number {
  const text = simplified(withoutVowelMarks(title)).toLowerCase();
  const kana = KANA.test(title), { ja, th } = unspaced.get(category) ?? {}, all = (pattern: RegExp | undefined, of: string) => (pattern ? [...of.matchAll(pattern)].map((found) => found[0]) : []); const listed = (patterns.get(category) ?? []).filter((_, i) => !(kana && i === 3)).flatMap((pattern) => all(pattern, text)), own = [...listed, ...(listed.length ? [] : all(ja, plainJapanese(title))), ...all(th, plainThai(title)), ...inRomance(title, category)]; // what Japanese shares with Chinese is counted once
  const whole = isRomance(title) ? "(?:s|es|ing|ers?)?(?!\\p{L}|(?<=club) d[eao])" : "", known = english.filter((word) => new RegExp(`(?<![\\p{L}\\p{N}])${word}${whole}`, "u").test(text)); // "jam" is no "jamón", "pub" no "público", and a "club de lectura" reads
  return [...own, ...known].reduce((sum, word) => sum + word.length, 0);
}
