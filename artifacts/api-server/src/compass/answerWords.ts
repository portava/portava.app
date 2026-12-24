/**
 * The words by which CompassVenueTerms and CompassGroundingEnvelope recognise a claim in the assistant's answer,
 * for the languages it answers in besides English. Without them an unverified opening time or price would reach
 * exactly those readers unchecked. The English words stay in those two files and are always checked as well.
 */
import type { ServerLocale } from "../i18n/index.js";

type Language = Exclude<ServerLocale, "en">;

/** Short vowels and the stretching mark are optional in Arabic writing: "مجانًا" and "مجانا" are one word. */
export function withoutVowelMarks(text: string): string { return text.replace(/[\u064B-\u0652\u0640]/g, ""); }

// \b only knows ASCII letters, so the borders of a Vietnamese word are spelled out.
const vi = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`, "iu");
// Arabic glues "and", "the", "in" and endings to a word, so any part of the text counts.
const ar = (words: string) => new RegExp(`(?:${withoutVowelMarks(words)})`, "iu");

export interface VenueWords {
  hours: RegExp; clock: RegExp; money: RegExp; price: RegExp; notVenue: RegExp; free: RegExp; budget: RegExp;
  /** A time that is a plan ("meet at 9"), not an opening time. */
  planned: RegExp;
  /** A price stated outright, also in a sentence that mentions a budget. */
  stated: RegExp;
}

export const VENUE_WORDS: Record<Language, VenueWords> = {
  vi: {
    hours: vi("mở cửa|đóng cửa|giờ mở|giờ đóng|giờ hoạt động|giờ làm việc|mở (?:đến|tới|từ|cả)|nhận khách (?:đến|tới|cuối)|cả ngày lẫn đêm|suốt ngày đêm"),
    clock: vi("\\d{1,2}\\s*(?:giờ|h|g)(?:\\s*\\d{1,2})?|\\d{1,2}[:h]\\d{2}|24\\s*/\\s*7|nửa đêm|giữa trưa|suốt ngày đêm|cả ngày lẫn đêm|\\d{1,2}\\s*(?:đến|tới|[-–])\\s*\\d{1,2}"),
    money: vi("[$€£¥₫]\\s*\\d[\\d.,]*|\\d[\\d.,]*\\s*(?:đồng|đ|vnđ|vnd|usd|eur|k|nghìn|ngàn|triệu|đô|đô la|euro|bảng|yên|baht|won|[₫$€£¥])"),
    price: vi("giá|giá vé|vé|phí|lệ phí|vào cửa|vào cổng|tham quan|tốn|mất phí|thu phí"),
    notVenue: vi("chuyến bay|máy bay|tàu|xe buýt|xe khách|xe máy|taxi|grab|di chuyển|đi lại|tuyến|khách sạn|đặt phòng|đặt chỗ"),
    free: vi("miễn phí|không mất phí|không thu phí|không tốn phí|vào cửa tự do"),
    budget: vi("ngân sách|giới hạn|dành ra|dự trù|tối đa|chi tiêu"),
    planned: vi("gặp|ghé|đến lúc|có mặt|nên đi|khởi hành|xuất phát|hẹn|gợi ý|dự định"),
    stated: vi("(?:giá vé|vé vào cửa|phí vào cửa|lệ phí|vé)\\s+(?:là|khoảng|từ|chỉ|=)"),
  },
  ar: {
    hours: ar("[يت]فتح|مفتوح|[يت]غلق|مغلق|ساعات العمل|ساعات الدوام|أوقات (?:العمل|الدوام|الزيارة)|مواعيد (?:العمل|الزيارة|الفتح)|آخر (?:دخول|موعد)|على مدار الساعة|طوال اليوم"),
    clock: ar("الساعة\\s*[\\d٠-٩]{1,2}|[\\d٠-٩]{1,2}(?::[\\d٠-٩]{2})?\\s*(?:صباحا|مساء|ظهرا|ليلا|ص(?!\\p{L})|م(?!\\p{L}))|[\\d٠-٩]{1,2}:[\\d٠-٩]{2}|24\\s*/\\s*7|منتصف الليل|على مدار الساعة|[\\d٠-٩]{1,2}\\s*(?:إلى|حتى|[-–])\\s*[\\d٠-٩]{1,2}"),
    money: ar("[\\d٠-٩][\\d٠-٩.,٫٬]*\\s*(?:ألف\\s*)?(?:دولار|يورو|دونغ|درهم|ريال|جنيه|دينار|باهت|ين(?!\\p{L})|usd|vnd|eur|[₫$€£¥])|[$€£¥₫]\\s*[\\d٠-٩]"),
    price: ar("سعر|أسعار|رسوم|تذكرة|تذاكر|الدخول|[يت]كلف|تكلفة|ثمن"),
    notVenue: ar("رحلة جوية|طيران|طائرة|قطار|حافلة|تاكسي|سيارة أجرة|مواصلات|النقل|فندق|حجز|المسار"),
    free: ar("مجاني|مجانا|دون رسوم|بدون رسوم|بلا رسوم"),
    budget: ar("ميزانية|الميزانية|حد أقصى|الحد الأقصى|إنفاق|تخصيص"),
    planned: ar("نلتقي|اللقاء|زيارة|الوصول|الانطلاق|المغادرة|يقترح|نقترح|أقترح|موعدنا"),
    stated: ar("(?:سعر (?:التذكرة|الدخول)|رسوم الدخول|التذكرة)\\s*(?:هو|هي|نحو|حوالي|=)"),
  },
};

export interface ClaimWords {
  hedge: RegExp; qualifier: RegExp; now: RegExp; state: RegExp; wait: RegExp; duration: RegExp; travel: RegExp; crowd: RegExp;
}

export const CLAIM_WORDS: Record<Language, ClaimWords> = {
  vi: {
    hedge: vi("thông tin gần nhất|lần gần nhất|không thể xác minh|chưa xác minh|chưa được xác minh|không xác minh được|thường|thông thường|nói chung|có thể|có lẽ|có khả năng|dường như|theo cộng đồng|du khách (?:báo|cho biết)|không có dữ liệu trực tiếp|dựa trên (?:trước đây|dữ liệu cũ|lịch sử)"),
    qualifier: vi("dự đoán|dự báo|dự kiến|suy luận|suy ra|báo cáo (?:khác nhau|trái ngược|mâu thuẫn)|dữ liệu cũ|đã cũ|lỗi thời|chưa có bằng chứng|chưa rõ|không rõ|ước tính"),
    now: vi("ngay bây giờ|bây giờ|hiện tại|hiện nay|hiện đang|lúc này|ngay lúc này|vào lúc này|đang"),
    state: vi("mở cửa|đóng cửa|đông|đông đúc|đông nghẹt|chật kín|kín chỗ|nhộn nhịp|sôi động|vắng|vắng vẻ|yên tĩnh|trống|hết chỗ|xếp hàng|hàng dài|chờ|đợi|nhảy múa"),
    wait: vi("(?:chờ|đợi|xếp hàng)[^.!?]{0,40}?\\d{1,3}\\s*(?:phút|p)|\\d{1,3}\\s*phút[^.!?]{0,20}?(?:chờ|đợi|xếp hàng)"),
    duration: vi("(?:\\d{1,3}|vài|một|hai|ba|bốn|năm|sáu|bảy|tám|chín|mười|mười lăm|hai mươi|ba mươi|bốn mươi|nửa)\\s*(?:phút|giờ|tiếng)"),
    travel: vi("đi bộ|cuốc bộ|tản bộ|lái xe|chạy xe|đi xe|đạp xe|xe máy|xe đạp|xe buýt|ô tô|taxi|grab|tàu|metro|phà|di chuyển|đi lại|cách (?:đây|đó)|từ cửa đến cửa"),
    crowd: vi("(?:mọi người|ai cũng|cả quán|cả khu|đám đông|khách)\\s+(?:đều\\s+)?đang\\s+\\p{L}+"),
  },
  ar: {
    hedge: ar("آخر ما (?:هو معروف|نعرف)|آخر معلومات|لا يمكن التحقق|تعذر التحقق|غير موثق|لم يتم التحقق|عادة|غالبا|في الغالب|عموما|ربما|على الأرجح|من المحتمل|يحتمل|قد (?:يكون|تكون)|بحسب (?:المسافرين|المجتمع|المستخدمين)|لا بيانات مباشرة|بناء على (?:الماضي|بيانات سابقة|السجل)"),
    qualifier: ar("متوقع|توقع|يتوقع|استنتاج|مستنتج|بلاغات (?:متضاربة|متناقضة)|البلاغات (?:متضاربة|متناقضة)|قديم|لا دليل حالي|غير معروف|غير معلوم|تقدير|تقريبا"),
    now: ar("الآن|حاليا|في هذه اللحظة|في الوقت الحالي|في هذه الأثناء|للتو"),
    state: ar("مفتوح|مغلق|مزدحم|مكتظ|ممتلئ|هادئ|فارغ|خال(?!\\p{L})|صاخب|طابور|طوابير|انتظار|يرقص"),
    wait: ar("(?:انتظار|ينتظر|طابور)[^.!؟?]{0,40}?[\\d٠-٩]{1,3}\\s*(?:دقيقة|دقائق)|[\\d٠-٩]{1,3}\\s*(?:دقيقة|دقائق)[^.!؟?]{0,20}?(?:انتظار|طابور)"),
    duration: ar("[\\d٠-٩]{1,3}\\s*(?:دقيقة|دقائق|ساعة|ساعات)|دقيقتين|دقيقتان|بضع دقائق|عدة دقائق|(?:خمس|عشر|ست|سبع|ثماني|تسع|ثلاث|أربع) (?:دقائق|ساعات)|ربع ساعة|نصف ساعة|ساعتين|ساعة واحدة"),
    travel: ar("سيرا|مشيا|على الأقدام|المشي|بالسيارة|القيادة|بالدراجة|بالحافلة|بالقطار|بالمترو|بالتاكسي|بسيارة أجرة|بالعبارة|الطريق إلى|تنقل|يبعد|تبعد|على بعد"),
    crowd: ar("(?:الجميع|الكل|المكان كله|الحشد|الناس)\\s+(?:الآن\\s+)?ي\\p{L}+"),
  },
};
