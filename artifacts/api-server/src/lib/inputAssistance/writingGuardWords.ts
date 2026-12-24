/**
 * The words by which a text that the assistant proposes is held back, for the languages it writes in besides English.
 *
 * lib/rentaBuddyScanner.ts knows a private room, a paid date, drugs, weapons and payment outside the app in English
 * only. Without these a proposal that is dropped in English would reach a Vietnamese or an Arabic reader. The groups are
 * the ones that drop an English proposal: private places and everything of high or critical severity. A word that is
 * also harmless stands here only together with what makes it mean this ("nhà mình" is a home, "cả nhà mình" everybody).
 */
import { withoutVowelMarks } from '../../compass/answerWords';

// \b only knows ASCII letters, so the borders of a word are spelled out.
const vi = (words: string) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${words})(?![\\p{L}\\p{M}\\p{N}])`, 'iu');
// Arabic writes "and", "in", "for" and "the" onto the word that follows.
const ar = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])[وفبلك]{0,2}(?:ال)?(?:${withoutVowelMarks(words)})(?!\\p{L})`, 'iu');

const VIETNAMESE: readonly RegExp[] = [
  // a private place
  vi('phòng khách sạn|phòng riêng|phòng (?:của )?(?:tôi|mình|tớ|anh|em)|(?<!cả )nhà (?:riêng|(?:của )?(?:tôi|mình|tớ|anh|em))|căn hộ (?:riêng|(?:của )?(?:tôi|mình|anh|em))|(?:đến|tới|ghé|qua) chỗ (?:tôi|mình|anh|em)|airbnb của (?:tôi|mình)'),
  // paid company, sex
  vi('gái gọi|trai gọi|trai bao|gái mại dâm|mại dâm|bán dâm|mua dâm|đi khách|thuê người yêu|dịch vụ (?:người lớn|tình dục|kích dục|tình cảm)|sugar (?:baby|daddy)|(?:mát[ -]?xa|massage) (?:kích dục|yoni|vui vẻ|từ a đến z)|bạn tình|tình một đêm|người tình'),
  vi('tình dục|quan hệ tình dục|làm tình|gợi dục|khiêu dâm|khiêu gợi|sexy|sex'),
  // payment outside the app
  vi('ngoài (?:ứng dụng|app)|không qua (?:ứng dụng|app)|chuyển khoản (?:riêng|trực tiếp) cho (?:tôi|mình|anh|em)|chỉ nhận (?:tiền mặt|chuyển khoản)'),
  // drugs, weapons
  vi('ma t(?:úy|uý)|cần sa|bồ đà|thuốc lắc|chất cấm|chất kích thích|cocain|cocaine|heroin|ketamin|ketamine|hàng đá|đập đá'),
  vi('vũ khí|súng|súng đạn|dao găm|dao bấm|con dao|mã tấu|kiếm Nhật'),
  // secrecy
  vi('một mình trong phòng|sẽ không ai biết|không ai biết đâu|chuyện này chỉ (?:có )?(?:hai )?(?:chúng ta|đứa mình|mình) biết|đừng (?:nói|kể) (?:với|cho|lại) ai|giữ bí mật (?:chuyện này|giữa)'),
];

const ARABIC: readonly RegExp[] = [
  ar('غرفتي|غرفة (?:في )?(?:ال)?فندق|غرفة خاصة|شقتي|شقة خاصة|منزلي|بيتي|منزل خاص|بيت خاص|مكاني الخاص'),
  ar('دعارة|بغاء|عاهرة|عاهرات|بائعة هوى|بائعات هوى|فتاة ليل|فتيات ليل|خدمة جنسية|خدمات جنسية|خدمات للكبار|خدمات البالغين|مرافقة جنسية|(?:تدليك|مساج) (?:جنسي|حميمي|بنهاية سعيدة|مع نهاية سعيدة)|علاقة عابرة|علاقات عابرة|خدمة رومانسية|خدمات رومانسية|رفيقة رومانسية|وقت حميمي|لقاء حميمي'),
  ar('جنسي|جنسيا|ممارسة الجنس|إباحي|إباحية|إثارة جنسية|مثيرة جنسيا'),
  ar('خارج التطبيق|دون التطبيق|بدون التطبيق|تحويل بنكي فقط|حول لي المال|حول المال لي|الدفع نقدا فقط'),
  ar('مخدر|مخدرات|حشيش|ماريجوانا|ماريوانا|كوكايين|هيروين|هروين|إكستاسي|كيتامين|ميثامفيتامين'),
  ar('سلاح|أسلحة|مسدس|مسدسات|بندقية|بنادق|سكين|سكاكين|خنجر'),
  ar('وحدنا في غرفتي|وحدك في غرفتي|لن يعرف أحد|لن يعلم أحد|سر بيننا|يبقى (?:هذا )?بيننا|لا تخبر(?:ي|وا)? أحدا?'),
];

/** Whether a proposal says in Vietnamese or Arabic what it may not say in English. Looked for in every text, whatever language was asked for. */
export function heldBackInOtherWords(text: string): boolean {
  const written = text.normalize('NFC');
  if (/\p{Script=Arabic}/u.test(written) && ARABIC.some((words) => words.test(withoutVowelMarks(written)))) return true;
  return VIETNAMESE.some((words) => words.test(written));
}
