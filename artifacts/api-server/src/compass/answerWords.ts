/**
 * The words by which CompassVenueTerms and CompassGroundingEnvelope recognise a claim in the assistant's answer,
 * for the languages it answers in besides English. Without them an unverified opening time or price would reach
 * exactly those readers unchecked. The English words stay in those two files and are always checked as well.
 */
import type { ServerLocale } from "../i18n/index.js"; import { CHINESE_CLAIM, CHINESE_VENUE, KOREAN_CLAIM, KOREAN_VENUE, simplified } from "./answerWordsEastAsia.js"; import { FRENCH_CLAIM, FRENCH_VENUE, PORTUGUESE_CLAIM, PORTUGUESE_VENUE, SPANISH_CLAIM, SPANISH_VENUE } from "./answerWordsRomance.js"; import { JAPANESE_CLAIM, JAPANESE_VENUE } from "./answerWordsJapanese.js"; import { THAI_CLAIM, THAI_VENUE } from "./answerWordsThai.js"; import { looksEnglish, plainJapanese, plainLatin, plainThai } from "./writtenForms.js";

type Language = Exclude<ServerLocale, "en">;

/**
 * Short vowels and the stretching mark are optional in Arabic writing: "مجانًا" and "مجانا" are one word. A Vietnamese
 * letter can come as one character or as a letter with its marks behind it; these patterns are written the first way.
 */
export function withoutVowelMarks(text: string): string { return text.normalize("NFC").replace(/[\u064B-\u0652\u0640]/g, ""); }

// \b only knows ASCII letters, so the borders of a Vietnamese word are spelled out.
const vi = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, "iu");
// Arabic glues "and", "the", "in" and endings to a word, so any part of the text counts.
const ar = (words: string) => new RegExp(`(?:${withoutVowelMarks(words)})`, "iu");

/** Whether a sentence is written in the reader's language. Then a remark about it is, too, also where only an English word gave it away ("24/7", "8:00 - 17:00"). */
const NOT_ENGLISH = { test: (sentence: string) => !looksEnglish(sentence) }, WRITTEN_IN: Record<Language, { test(sentence: string): boolean }> = { es: NOT_ENGLISH, pt: NOT_ENGLISH, fr: NOT_ENGLISH, ja: /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u, th: /\p{Script=Thai}/u, vi: /[ăâđêôơư\u1EA0-\u1EF9]/iu, ar: /\p{Script=Arabic}/u, ko: /\p{Script=Hangul}/u, zh: /\p{Script=Han}/u };
export const remarkLanguage = (found: ServerLocale, reader: ServerLocale, sentence: string): ServerLocale =>
  (found === "en" && reader !== "en" && WRITTEN_IN[reader].test(sentence) ? reader : found);

export interface VenueWords {
  hours: RegExp; clock: RegExp; money: RegExp; price: RegExp; notVenue: RegExp; budget: RegExp;
  /** Free admission said outright. Free wifi is not. */
  free: RegExp;
  /** The bare word. It is about admission when the question or the sentence is about its price. */
  gratis: RegExp;
  /** A time that is a plan ("meet at 9"), not an opening time. */
  planned: RegExp;
  /** A price stated outright, also in a sentence that mentions a budget. */
  stated: RegExp;
}

/** Not behind one of these words: "(?<!á )đông" alone would also stop at "khá đông". */
const notAfter = (words: string) => `(?<!(?<!\\p{L})(?:${words}) )`;
// "phục vụ [khách mỗi ngày] từ 7 giờ": what can stand between the verb and the time.
const VI_EVERY_DAY = "(?:,?\\s+(?:buổi|hằng|hàng|mọi|mỗi|các|cả|suốt|liên|tục|thường|chỉ|thứ|hai|ba|tư|năm|sáu|bảy|chủ|nhật|ngày|đêm|tối|sáng|trưa|chiều|tuần|trong|khách|bữa|vé|cửa|chợ|du))*,?";
const VI_FREE = "(?:miễn phí|không mất phí|không mất tiền|không thu phí|không thu tiền|không tốn phí)";
// Places one pays to enter. "Bảo tàng này miễn phí" is about admission, "Bảo tàng có wifi miễn phí" is not.
const VI_PLACE = "(?:bảo tàng|nhà thờ|chùa|đền|miếu|lăng|hội quán|nhà cổ|công viên|vườn|bãi biển|thác|hang|động|triển lãm|phòng tranh|sự kiện|lễ hội|buổi diễn|buổi biểu diễn|di tích|địa điểm|điểm này|nơi này|chỗ này|ở đây|tại đây|cầu)";
const VI_HOUR = "(?:một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|mười một|mười hai)";
// "2 giờ" is two o'clock and two hours: "dành khoảng 2 giờ" says how long something takes.
const VI_NO_LENGTH = "(?<!(?<!\\p{L})(?:dành|mất|tốn|ở lại|trong|vòng|kéo dài|suốt|thêm|cần)(?: (?:ra|khoảng|chừng|tầm|hơn|gần|ít nhất|tối đa))* )";
// The hours of the clock in words, which Arabic prefers to digits. The same words count things ("المرة الثانية").
const AR_HOUR = "(?:الواحدة|الثانية(?: عشرة?)?|الثالثة|الرابعة|الخامسة|السادسة|السابعة|الثامنة|التاسعة|العاشرة|الحادية عشرة?)";
const AR_FREE = "(?:مجاني|مجانا|بالمجان|(?:دون|بدون|بلا) (?:رسوم|مقابل))";
const AR_PLACE = "(?:المتحف|المعبد|الكنيسة|الكاتدرائية|الباغودا|الضريح|الحديقة|المنتزه|الشاطئ|الشلال|الكهف|المعرض|المهرجان|الفعالية|العرض|الموقع|المكان|الجسر)";

export const VENUE_WORDS: Record<Language, VenueWords> = { ko: KOREAN_VENUE, zh: CHINESE_VENUE, es: SPANISH_VENUE, pt: PORTUGUESE_VENUE, fr: FRENCH_VENUE, ja: JAPANESE_VENUE, th: THAI_VENUE,
  vi: {
    hours: vi(`mở cửa|đóng cửa|(?:giờ|thời gian) (?:mở|đóng|hoạt động|làm việc|phục vụ|nhận khách|vào cuối)|mấy giờ[^.!?]{0,30} (?:mở|đóng|nghỉ)|(?:mở|đóng|nghỉ)[^.!?]{0,20} mấy giờ|làm việc${VI_EVERY_DAY}\\s+(?:từ|đến|tới|\\d{1,2}(?:[:h]\\d{2}|\\s?(?:giờ|h|g))?)|(?:mở|đóng)(?! đầu| rộng| màn)${VI_EVERY_DAY}\\s+(?:đến|tới|từ|lúc|vào|khoảng|cho đến|cho tới|trước|sau|muộn|sớm|\\d{1,2}(?:[:h]\\d{2}|\\s?(?:giờ|h|g))?)|${notAfter("các|những|nhiều|số")}hoạt động${VI_EVERY_DAY}\\s+(?:từ|đến|tới|cho đến|cho tới|lúc)|(?:phục vụ|nhận khách|đón khách|tiếp khách|bán(?! đảo| kính)|${notAfter("cuộc")}họp)${VI_EVERY_DAY}\\s+(?:từ|đến|tới|cho đến|cho tới|hàng từ)|(?:nhận khách|lượt khách|lượt vào) cuối|24\\s*/\\s*(?:7|24)|cả ngày lẫn đêm|suốt ngày đêm`),
    clock: vi(`${VI_NO_LENGTH}(?:\\d{1,2}\\s*(?:giờ|h|g)(?:\\s*\\d{1,2})?|\\d{1,2} rưỡi|${VI_HOUR} giờ)|\\d{1,2}[:h]\\d{2}|24\\s*/\\s*(?:7|24)|nửa đêm|giữa trưa|suốt ngày đêm|cả ngày lẫn đêm|\\d{1,2}\\s*(?:đến|tới|[-–])\\s*\\d{1,2}(?:\\s?(?:h|g))?`),
    money: vi("[$€£¥₫]\\s*\\d[\\d.,]*|\\d[\\d.,]*\\s*(?:đồng|đ|vnđ|vnd|usd|eur|k|nghìn|ngàn|triệu|đô|đô la|euro|bảng|yên|baht|won|[₫$€£¥])"),
    price: vi(`${notAfter("đánh")}giá|vé|lệ phí|${notAfter("miễn|mất|thu|tốn|tính")}phí|${notAfter("không")}(?:mất|thu|tính) phí|vào cửa|vào cổng|vào[^.!?]{0,20} (?:bao nhiêu|mất tiền)|tốn`),
    notVenue: vi("chuyến bay|máy bay|tàu|xe buýt|xe khách|xe máy|taxi|grab|di chuyển|đi lại|tuyến|khách sạn|đặt phòng|đặt chỗ"),
    free: vi(`(?:vào cửa|vào cổng|vào thăm|vào xem|tham quan|vé)[^.!?;,]{0,30}? ${VI_FREE}|${VI_FREE}[^.!?;,]{0,12}? (?:vé|vào cửa|vào cổng|vào thăm|tham quan)|(?:là|đều) ${VI_FREE}|${VI_PLACE}(?:\\s+(?!(?:có|cho|cung|với|wifi|gửi|đỗ|nước|bãi)\\s)[\\p{L}\\p{N}]+){0,5}\\s+${VI_FREE}|miễn vé|không (?:cần|phải) (?:mua )?vé|không (?:bán|thu) vé|vào (?:cửa )?tự do`),
    gratis: vi(`${VI_FREE}|free`),
    budget: vi("ngân sách|giới hạn|dành (?:ra|khoảng|chừng|tầm|\\d[\\d.,]*)|dự trù|tối đa|chi tiêu"),
    planned: vi("gặp|ghé|đến lúc|có mặt|nên đi|khởi hành|xuất phát|hẹn|gợi ý|dự định"),
    stated: vi("(?:giá vé|vé vào cửa|phí vào cửa|lệ phí|vé)\\s+(?:là|khoảng|từ|chỉ|=)"),
  },
  ar: {
    hours: ar("[يت]فتح|مفتوح|[يت]غلق|مغلق|أبوابه|(?:ساعات|أوقات|مواعيد) (?:ال)?(?:عمل|دوام|زيارة|افتتاح|فتح|إغلاق)|الدوام|[يت]عمل(?:ون)?(?:\\s+[^\\s.!؟?،؛]+){0,4}?\\s+(?:من|حتى|بين|إلى)(?!\\p{L})|[يت]ستقبل(?!ك)|[يت]قدم(?:\\s+[^\\s.!؟?،؛]+){0,4}?\\s+حتى(?!\\p{L})|متى [يت](?:عمل|فتح|غلق)|متاح للزوار|آخر (?:دخول|موعد)|على مدار الساعة|طوال اليوم|24\\s*/\\s*(?:7|24)"),
    clock: ar(`الساعة\\s*(?:[\\d٠-٩]{1,2}|${AR_HOUR})|(?:من|حتى|إلى|عند|بين|قبل|بعد)\\s+${AR_HOUR}|${AR_HOUR}(?:\\s+(?:والنصف|والربع|والثلث|إلا ربعا|إلا الربع|إلا ثلثا))?\\s+(?:صباحا|مساء|ظهرا|ليلا|عصرا|فجرا)|[\\d٠-٩]{1,2}(?::[\\d٠-٩]{2})?\\s*(?:صباحا|مساء|ظهرا|ليلا|عصرا|فجرا)|(?<![\\d٠-٩.,])(?:1[0-2]|0?[1-9]|١[٠-٢]|[١-٩])(?::[\\d٠-٩]{2})?\\s*[صم](?!\\p{L})|[\\d٠-٩]{1,2}:[\\d٠-٩]{2}|24\\s*/\\s*(?:7|24)|منتصف الليل|على مدار الساعة|[\\d٠-٩]{1,2}\\s*(?:إلى|حتى|[-–])\\s*[\\d٠-٩]{1,2}`),
    money: ar("[\\d٠-٩][\\d٠-٩.,٫٬]*\\s*(?:(?:ألف|آلاف|مليون|ملايين)\\s*)?(?:دولار|يورو|دونغ|درهم|ريال|جنيه|دينار|باهت|ين(?!\\p{L})|usd|vnd|eur|[₫$€£¥])|[$€£¥₫]\\s*[\\d٠-٩]"),
    price: ar("سعر|أسعار|(?<!(?:دون|بدون|بلا) )رسوم|تذكرة|تذاكر|الدخول|[يت]كلف|تكلفة|ثمن"),
    notVenue: ar("رحلة جوية|طيران|طائرة|قطار|حافلة|تاكسي|سيارة أجرة|مواصلات|النقل|فندق|حجز|المسار"),
    free: ar(`(?:دخول|تذكرة|تذاكر|التذكرة|التذاكر|زيارة|الزيارة)[^.!؟?؛،]{0,25}?${AR_FREE}|${AR_FREE}[^.!؟?؛،]{0,10}?(?:دخول|للدخول|للزوار)|مجانية الدخول|(?:هو|هي) مجاني|${AR_PLACE}(?:\\s+(?!واي|فاي|إنترنت|موقف|مواقف|مياه|قهوة|شاي|دليل|فيه|به|بها|لديه|يوفر|توفر|يقدم|تقدم)[^\\s.!؟?،؛]+){0,3}\\s+مجاني|لا (?:رسوم|توجد رسوم) (?:دخول|للدخول|على الدخول)|(?:دون|بدون|بلا) (?:تذكرة|تذاكر)|لا (?:تذاكر|تذكرة)|لا (?:يتطلب|تتطلب|يحتاج|تحتاج)(?: إلى)? تذكرة`),
    gratis: ar(`${AR_FREE}|\\bfree\\b`),
    budget: ar("ميزانية|الميزانية|حد أقصى|الحد الأقصى|إنفاق|تخصيص"),
    planned: ar("نلتقي|اللقاء|زيارة|الوصول|الانطلاق|المغادرة|يقترح|نقترح|أقترح|موعدنا"),
    stated: ar("(?:سعر (?:التذكرة|الدخول)|رسوم الدخول|التذكرة)\\s*(?:هو|هي|نحو|حوالي|=)"),
  },
};

export interface ClaimWords {
  hedge: RegExp; qualifier: RegExp; now: RegExp; state: RegExp; wait: RegExp; duration: RegExp; travel: RegExp; crowd: RegExp;
}

// "đông" is a crowd, winter and the east; "chờ" is a queue and what a city does with its visitors.
const VI_BUSY = `${notAfter("mùa|trời|phía|hướng|miền|bờ|biển|vùng|cửa|hà|á|trung")}đông(?! (?:nam|bắc|dương|y|á|âu|ba|hà|giang|anh|sơn|phương|hưng|kinh|tây|lạnh))`;
const VI_WAIT = "(?:chờ|đợi)(?! (?:bạn|đón|mong))";
const VI_STATE = `(?:mở cửa|đóng cửa|${VI_BUSY}|đông đúc|đông nghẹt|chật kín|chật cứng|kín chỗ|kín bàn|hết bàn|(?<=(?:đang|còn|vẫn|đã) )(?:mở|đóng)(?! (?:đầu|rộng|màn|góp|vai|phim))|nhộn nhịp|sôi động|vắng|vắng vẻ|yên tĩnh|trống|hết chỗ|xếp hàng|hàng dài|${VI_WAIT}|nhảy múa)`;
const VI_PERSON = "bạn|mình|tôi|ta|nhóm|em|anh|chị|khách|mọi người|cả nhà";

export const CLAIM_WORDS: Record<Language, ClaimWords> = { ko: KOREAN_CLAIM, zh: CHINESE_CLAIM, es: SPANISH_CLAIM, pt: PORTUGUESE_CLAIM, fr: FRENCH_CLAIM, ja: JAPANESE_CLAIM, th: THAI_CLAIM,
  vi: {
    // "có thể" is "may" before a state ("có thể đang đông") and "can" after a person ("bạn có thể ghé"). "bình thường" is "as normal".
    hedge: vi(`thông tin gần nhất|lần gần nhất|không thể xác minh|chưa xác minh|chưa được xác minh|không xác minh được|${notAfter("bình|phi|khác|coi|xem|tầm")}thường(?! lệ)|nói chung|${notAfter(VI_PERSON)}có thể(?= (?:đang|đã|sẽ|khá|hơi|rất|còn|vẫn|không|phải|mất|kéo dài|lên đến|là|${VI_STATE})(?![\\p{L}\\p{N}]))|có lẽ|có khả năng|dường như|hình như|theo cộng đồng|du khách (?:báo|cho biết)|không có dữ liệu trực tiếp|dựa trên (?:trước đây|dữ liệu cũ|lịch sử)`),
    qualifier: vi("dự đoán|dự báo|dự kiến|suy luận|suy ra|báo cáo (?:khác nhau|trái ngược|mâu thuẫn)|dữ liệu cũ|đã cũ|lỗi thời|chưa có bằng chứng|chưa rõ|không rõ|ước tính"),
    // "đang" alone is only the form of a verb ("bạn đang tìm"); before a state it says how things are now, unless after "if".
    now: vi(`ngay bây giờ|bây giờ|hiện tại|hiện nay|hiện đang|hiện giờ|lúc này|giờ này|${notAfter("xuất|thực|thể|phát|biểu|tái|ẩn")}hiện(?! (?:đại|vật|lên|ra|diện|trường|thực|hữu|hình|tượng))|(?<!(?<!\\p{L})(?:nếu|khi|lỡ)\\s[^,.!?;]{0,40})${notAfter(VI_PERSON)}đang(?= (?:(?:rất|khá|hơi|còn|vẫn|không|cực kỳ|bắt đầu) )?${VI_STATE}(?![\\p{L}\\p{N}]))`),
    state: vi(VI_STATE),
    wait: vi("(?:chờ|đợi|xếp hàng)[^.!?]{0,40}?\\d{1,3}\\s*(?:phút|p)|\\d{1,3}\\s*phút[^.!?]{0,20}?(?:chờ|đợi|xếp hàng)"),
    duration: vi("(?:\\d{1,3}|vài|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|mười lăm|hai mươi|ba mươi|bốn mươi|nửa)\\s*(?:phút|giờ|tiếng)"),
    travel: vi("đi bộ|cuốc bộ|tản bộ|lái xe|chạy xe|đi xe|đạp xe|xe máy|xe đạp|xe buýt|ô tô|taxi|grab|tàu|metro|phà|di chuyển|đi lại|cách (?:đây|đó)|cách(?=[^.!?]{0,40} phút)|từ cửa đến cửa"),
    crowd: vi(`(?:mọi người|ai cũng|cả quán|cả khu|đám đông|${notAfter("du|hành|quý")}khách)\\s+(?:đều\\s+)?đang\\s+(?!(?:ở|tìm|muốn|cần|định|có|lên|đi|quan|băn|phân)(?![\\p{L}\\p{N}]))\\p{L}+`),
  },
  ar: {
    // "إعادة" and "السعادة" have "عادة" (usually) inside them.
    hedge: ar("آخر ما (?:هو معروف|نعرف)|آخر معلومات|لا يمكن التحقق|تعذر التحقق|غير موثق|لم يتم التحقق|(?<!\\p{L})و?عادة(?!\\p{L})|غالبا|في الغالب|عموما|ربما|على الأرجح|من المحتمل|يحتمل|قد (?:يكون|تكون)|بحسب (?:المسافرين|المجتمع|المستخدمين)|لا بيانات مباشرة|بناء على (?:الماضي|بيانات سابقة|السجل)"),
    // "المدينة القديمة" is the old town and qualifies nothing.
    qualifier: ar("متوقع|توقع|يتوقع|استنتاج|مستنتج|بلاغات (?:متضاربة|متناقضة)|البلاغات (?:متضاربة|متناقضة)|(?:بيانات|معلومات|بلاغات|تقارير|قراءة|البيانات|المعلومات) (?:ال)?قديم|لا دليل حالي|غير معروف|غير معلوم|تقدير|تقريبا"),
    now: ar("الآن|الان(?!\\p{L})|حاليا|في هذه (?:اللحظة|الساعة|الأثناء)|في الوقت الحالي|في هذا الوقت(?! من)|للتو"),
    state: ar("مفتوح|يفتح أبواب|مغلق|مقفل|مزدحم|زحام|ازدحام|يعج|مكتظ|ممتلئ|هادئ|فارغ|خال(?:ي|ية)?(?!\\p{L})|صاخب|طابور|طوابير|انتظار(?!ك)|يرقص"),
    wait: ar("(?:انتظار|نتظر|طابور)[^.!؟?]{0,40}?(?:[\\d٠-٩]{1,3}\\s*(?:دقيقة|دقائق)|ربع ساعة|نصف ساعة|ساعة كاملة)|[\\d٠-٩]{1,3}\\s*(?:دقيقة|دقائق)[^.!؟?]{0,20}?(?:انتظار|طابور)"),
    duration: ar("[\\d٠-٩]{1,3}\\s*(?:دقيقة|دقائق|ساعة|ساعات)|دقيقتين|دقيقتان|بضع دقائق|عدة دقائق|(?:خمس|عشر|ست|سبع|ثماني|تسع|ثلاث|أربع) (?:دقائق|ساعات)|(?:عشرة?|عشرون|عشرين|ثلاثون|ثلاثين|أربعون|أربعين|خمسون|خمسين) دقيقة|ربع ساعة|نصف ساعة|ساعتين|ساعة واحدة"),
    travel: ar("سيرا|السير إلى|السير إلي|مشيا|على الأقدام|المشي|بالسيارة|القيادة|بالدراجة|بالحافلة|بالقطار|بالمترو|بالتاكسي|بسيارة أجرة|بالعبارة|الطريق إلى|تنقل|يبعد|تبعد|على بعد"),
    // The Arabic present is also "people love this cafe": it is about this moment with "now", or with what a crowd does on the spot.
    crowd: ar("(?:الجميع|الكل|المكان كله|الحشد|الناس)\\s+(?:(?:الآن|حاليا)\\s+ي\\p{L}+|ي\\p{L}+[^.!؟?]{0,30}(?:الآن|حاليا)|(?:يرقص|يغن|يصطف|يتزاحم|ينتظر))"),
  },
};

/** A text spelled the way the words of its language are looked for. English words are looked for in the text as it is. */
export function readable(language: ServerLocale, text: string): string {
  switch (language) {
    case "en": return text;
    case "zh": return simplified(text);
    case "es": case "pt": case "fr": return plainLatin(text);
    case "ja": return plainJapanese(text);
    case "th": return plainThai(text);
    default: return withoutVowelMarks(text);
  }
}
