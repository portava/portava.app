/**
 * What people write in the app's other languages when they plan something together, for the intents of telegraphIntent.ts.
 *
 * A conversation can hold several languages, so these are looked for in every message, whatever language the app is in.
 * A false alarm puts a card nobody asked for into somebody's conversation. So a phrase stands here only when it hardly
 * means anything else: "ở đâu" also asks where somebody is, "làm gì" what they are doing, and neither is a wish to go out.
 *
 * Many people type Vietnamese without its marks, and then one spelling is several words: "bien" is the sea, "become" and
 * "know", "noi chuyen" is a connecting flight and a chat. Such messages have a list of their own, of phrases that stay
 * clear without marks; what does not stay clear is left out of it.
 */
import { withoutVowelMarks } from "../compass/answerWords.js"; import { simplified } from "../compass/answerWordsEastAsia.js"; import { CHINESE, KOREAN } from "./telegraphIntentWordsEastAsia.js"; import { JAPANESE } from "./telegraphIntentWordsJapanese.js"; import { ROMANCE, wantedIn } from "./telegraphIntentWordsRomance.js"; import { THAI } from "./telegraphIntentWordsThai.js"; import { plainJapanese, plainLatin, plainThai, wholeWords } from "../compass/writtenForms.js";
import type { IntentType } from "./telegraphIntent.js";

type Phrases = Partial<Record<IntentType, readonly string[]>>;

/** What follows an idea that is put to the others: "đi biển không?", "đi biển nhé". */
const ASKED = "(?:không|ko|k|hông|hem|nhé|nha|đi|chung|cùng|cuối tuần|hôm nay|ngày mai|mai|tối nay|chiều nay|sáng mai)";
const ASKED_PLAIN = "(?:khong|ko|k|hong|hem|nhe|nha|di|chung|cung|cuoi tuan|hom nay|ngay mai|mai|toi nay|chieu nay|sang mai)";
const WE = "(?:mọi người|cả nhóm|cả nhà|cả đám|các bạn|chúng ta|chúng mình|tụi mình|bọn mình|mình|bạn|anh|chị|em|cậu)";
const WE_PLAIN = "(?:moi nguoi|ca nhom|ca nha|ca dam|cac ban|chung ta|chung minh|tui minh|bon minh|minh|ban|anh|chi|em|cau)";

const VIETNAMESE: Phrases = {
  create_meetup: [
    "(?<!(?:lần đầu|đã|từng|vừa|mới|hồi|không) )gặp nhau", "hẹn gặp(?! lại)", "hẹn nhau", "gặp mặt", "tụ tập", "tụ họp",
    `đi chơi (?:chung|cùng nhau|với nhau|với mình|${ASKED})`,
  ],
  time_poll: [
    `(?:khi nào|bao giờ|lúc nào|hôm nào|ngày nào) (?:thì )?${WE} (?:rảnh|tiện|gặp|đi được|đi)`, "mấy giờ (?:thì )?(?:được|ổn|tiện|rảnh|gặp|hẹn|tập trung|xuất phát)",
    "(?:gặp|hẹn|đi|tập trung|xuất phát) (?:lúc )?mấy giờ", "(?:bình chọn|chọn|chốt) (?:giờ|ngày|thời gian)", "rảnh (?:vào )?(?:thứ|chủ nhật|cuối tuần|ngày)",
  ],
  availability_match: [
    `${WE} (?:có )?rảnh`, "rảnh (?:không|ko|k|hông|hem|chứ|chưa)", "(?:khi nào|bao giờ|lúc nào|hôm nào|ngày nào) rảnh", "ngày nào (?:được|tiện|tiện nhất)", "lịch (?:rảnh|trống)",
  ],
  add_to_plan: [
    "(?:thêm|đưa|bỏ|cho) (?:\\S+ ){0,4}vào (?:kế hoạch|lịch trình|lịch|chuyến đi)", "(?:đặt|book) (?:chỗ này|quán này|tour này|phòng này|vé này|cái này)",
  ],
  food: [
    "ăn (?:gì|ở đâu|đâu|món gì|chỗ nào|sáng|trưa|tối|khuya|đêm|vặt)", "đi ăn", "bữa (?:sáng|trưa|tối)", "quán ăn", "quán (?:nào|gì) (?:ăn )?ngon", "nhà hàng (?:nào|gì|ngon)",
    "chỗ ăn", "(?:món|đồ ăn|ăn) (?:gì |nào )?ngon", "đói (?:bụng|quá|rồi|lắm|thế|ghê|meo)",
  ],
  nightlife: ["(?:quán|đi|lên|ra) bar", "(?:đi|quán|làm) nhậu", `nhậu ${ASKED}`, "uống (?:bia|rượu|cocktail)", "bia hơi", "hộp đêm", "vũ trường", "đi (?:club|pub|quẩy)", "(?:cuộc sống|vui chơi|chơi) (?:về )?đêm"],
  beach: ["(?:đi|ra|tắm|chơi) biển", "bãi (?:biển|tắm)", "biển (?:nào )?đẹp", "đi bơi", "bơi lội", "lặn (?:biển|ngắm|san hô)", "(?:đi|tour|chơi) (?:đảo|các đảo)"],
  attraction: [
    `(?:nên|có thể|${WE}) (?:nên |có thể )?làm gì (?:ở|tại|hôm nay|ngày mai|mai|cuối tuần|tối nay|chiều nay|bây giờ)`, "có gì (?:chơi|để xem|để chơi)", "(?:ở|tại) (?:\\S+ ){1,3}có gì (?:hay|vui|đẹp)", "chơi gì (?:ở|tại|hôm nay|tối nay|cuối tuần|ngày mai)",
    "đi đâu chơi", "tham quan", "bảo tàng", "danh lam", "thắng cảnh", "địa điểm (?:du lịch|nổi tiếng|đẹp)", "(?:đi|thăm|viếng|ngôi) (?:chùa|đền)", "nên (?:ghé|thăm|xem) (?:đâu|gì|chỗ nào)",
  ],
  transport: [
    "(?:đến|tới|ra|về|đi|qua) (?:\\S+ ){0,4}bằng (?:gì|xe gì|cách nào)", "đi (?:\\S+ ){1,3}(?:kiểu gì|như thế nào)", "(?:đến|tới|ra|về) (?:đó|đây|sân bay|khách sạn|bến xe|nhà ga|trung tâm|phố cổ) (?:kiểu gì|như thế nào|thế nào|cách nào)",
    "(?:đặt|gọi|bắt|thuê) (?:xe|taxi|grab)", "đặt vé (?:xe|tàu|máy bay)",
    "phương tiện (?:đi lại|di chuyển|công cộng|nào|gì)", "bao xa", "xe buýt (?:nào|số mấy)", "đưa đón sân bay",
  ],
  layover_activity: [
    "quá cảnh", "nối chuyến", "chuyến (?:bay )?nối", "transit (?:ở|tại)", "(?:chờ|đợi|\\d+ ?(?:tiếng|giờ|h)) (?:\\S+ ){0,4}(?:ở|tại|trong) sân bay",
    "(?:ra khỏi|rời khỏi|rời) sân bay", "làm gì (?:ở|tại|trong) sân bay",
  ],
  layover_food: ["(?:ăn|quán|nhà hàng) (?:\\S+ ){0,4}(?:ở|tại|gần|quanh|trong) sân bay"],
  layover_meetup: ["(?:gặp|hẹn) (?:\\S+ ){0,3}(?:ở|tại|gần|trong) sân bay"],
  find_place: [
    "(?:ở đâu|chỗ nào) (?:bán|có|cho thuê)", "(?:mua|tìm|thuê|đổi tiền|rút tiền) (?:\\S+ ){0,4}ở đâu", "chỗ nào (?:đẹp|hay|vui|ngon|tốt|ổn|để)",
    "(?:gợi ý|giới thiệu|recommend) (?:\\S+ ){0,4}(?:chỗ|địa điểm|nơi|quán)", "nên đi đâu", "đi đâu (?:bây giờ|giờ|hôm nay|tối nay|cuối tuần|đây|nhỉ|ta)",
  ],
  suggest_activity: ["có (?:ai )?(?:gợi ý|ý tưởng|đề xuất) (?:gì|nào)", "ai có (?:gợi ý|ý tưởng|đề xuất)", "gợi ý (?:gì|cho)", "(?:có gì|gì đó|làm gì|cái gì) (?:cho )?vui"],
  general_plan: ["lịch trình", "lên (?:kế hoạch|lịch)", "kế hoạch (?:cho|là gì|thế nào|đi|chuyến|hôm nay|ngày mai|cuối tuần)"],
};

const VIETNAMESE_WITHOUT_MARKS: Phrases = {
  create_meetup: ["(?<!(?:lan dau|da|tung|vua|moi|hoi|khong) )gap nhau", "hen gap(?! lai)", "hen nhau", "gap mat", `di choi (?:chung|cung nhau|voi nhau|voi minh|${ASKED_PLAIN})`],
  time_poll: [
    `(?:khi nao|bao gio|luc nao|hom nao|ngay nao) (?:thi )?${WE_PLAIN} (?:ranh|gap|di duoc)`, "may gio (?:thi )?(?:duoc|on|ranh|gap|hen|tap trung|xuat phat)",
    "(?:gap|hen|tap trung|xuat phat) (?:luc )?may gio", "(?:binh chon|chot) (?:gio|ngay nao|thoi gian)", "ranh (?:vao )?(?:thu (?:hai|ba|tu|nam|sau|bay|\\d)|chu nhat|cuoi tuan)",
  ],
  availability_match: [`${WE_PLAIN} (?:co )?ranh (?:khong|ko|k|hong|hem|chua)`, "co ranh (?:khong|ko|k|hong|hem)", "(?:khi nao|bao gio|luc nao|hom nao|ngay nao) ranh", "lich (?:ranh|trong)"],
  add_to_plan: ["(?:them|dua|bo|cho) (?:\\S+ ){0,4}vao (?:ke hoach|lich trinh|chuyen di)", "(?:dat|book) (?:cho nay|quan nay|tour nay|phong nay|ve nay|cai nay)"],
  food: [
    `di an (?:gi|sang|trua|toi|khuya|vat|com|pho|bun|lau|hai san|o dau|${ASKED_PLAIN})`, "(?:di|nen|muon|se|toi nay|trua nay|hom nay) an gi", "an gi (?:day|bay gio|ngon|nhi)", "an o dau",
    "an (?:trua|toi|khuya) (?:o dau|chua|khong|ko|nhe|nha|chung|cung)", "quan an ngon", "quan nao ngon", "nha hang (?:nao|ngon)", "mon (?:gi |nao )?ngon", "doi bung",
  ],
  nightlife: ["quan (?:bar|nhau)", "di bar", `di nhau ${ASKED_PLAIN}`, "uong (?:bia|ruou|cocktail)", "bia hoi", "hop dem", "vu truong"],
  beach: [`(?:di|ra|tam|di tam) bien (?:choi|choi chung|o dau|nao|${ASKED_PLAIN})`, "bai bien", "bai tam", "lan (?:bien|san ho)", "di boi"],
  attraction: ["co gi choi", "o (?:\\S+ ){1,3}co gi (?:hay|vui|dep)", "choi gi (?:o|tai|hom nay|toi nay|cuoi tuan|ngay mai)", "di dau choi", "nen lam gi (?:o|tai|hom nay|ngay mai|cuoi tuan)", "diem tham quan", "di tham quan", "bao tang", "thang canh", "dia diem (?:du lich|noi tieng)"],
  transport: ["(?:den|toi|ra|ve|di) (?:\\S+ ){0,4}bang (?:gi|xe gi|cach nao)", "(?:dat|goi|bat|thue) (?:xe|taxi|grab)", "dat ve (?:xe|tau|may bay)", "phuong tien (?:di lai|di chuyen|cong cong)", "bao xa", "xe buyt"],
  layover_activity: ["qua canh", "transit (?:o|tai)", "(?:cho|doi|\\d+ ?(?:tieng|gio|h)) (?:\\S+ ){0,4}(?:o|tai|trong) san bay", "(?:ra khoi|roi khoi|roi) san bay", "lam gi (?:o|tai|trong) san bay"],
  layover_food: ["(?:an|quan|nha hang) (?:\\S+ ){0,4}(?:o|tai|gan|quanh|trong) san bay"],
  layover_meetup: ["(?:gap|hen) (?:\\S+ ){0,3}(?:o|tai|gan|trong) san bay"],
  find_place: [
    "(?:o dau|cho nao) (?:ban|cho thue)", "(?:mua|tim|thue|doi tien|rut tien) (?:\\S+ ){0,4}o dau", "cho nao (?:dep|hay|vui|ngon|tot|de)", "(?:goi y|gioi thieu) (?:\\S+ ){0,4}(?:dia diem|quan)",
    "nen di dau", "di dau (?:bay gio|hom nay|toi nay|cuoi tuan|nhi)",
  ],
  suggest_activity: ["co (?:ai )?(?:goi y|y tuong|de xuat) (?:gi|nao)", "ai co (?:goi y|y tuong|de xuat)", "goi y (?:gi|cho)", "lam gi cho vui"],
  general_plan: ["lich trinh", "len ke hoach", "ke hoach (?:cho|la gi|the nao|di|chuyen|hom nay|ngay mai|cuoi tuan)"],
};

/** The question word of the Arabic that people speak in different countries. */
const WHAT = "(?:ماذا|ما الذي|شو|ايش|وش|شنو|ايه)";
const WHERE = "(?:اين|وين|فين|الى اين)";
const WHEN = "(?:متى|امتى|ايمتى|وقتاش)";
const FREE = "(?:فاضي|فاضية|فاضيين|فاضين|متفرغ|متفرغة|متفرغين)";
const HOW = "(?:كيف|ازاي|شلون|كيفاش)";
const PLACE_OF = "(?:مطعم|مطاعم|مكان|اماكن|مقهى|كافيه)";
const NEAR = "(?:في|عند|قرب|بقرب|بجانب|حول|داخل|جوا)";
const MEET = "س?(?:نلتقي|نتقابل|نتلاقى|نتلاقا|نجتمع|نتجمع)";
const EAT = "(?:ناكل|نتعشى|نتغدى|نفطر)";
/** Ways of asking for something, before the verb. */
const MAY = "(?:ممكن |يمكن |نقدر |نقدر ان |يمكننا ان |علينا ان |لازم |راح |رح |بدنا |ينفع )?";

// Written as usual and read in the plain spelling below.
const ARABIC: Phrases = {
  create_meetup: [`(?<!(?:حتى|الى ان|لحد ما|لحين) )${MEET}`, "نشوف بعض", "(?:نطلع|نخرج) (?:سوا|معا|مع بعض)", "لقاء (?:اليوم|غدا|بكرة|الليلة)"],
  time_poll: [
    `${WHEN} (?:${MEET}|نروح|نطلع|نخرج|نذهب|يناسبكم|يناسبك|يناسب الجميع|الجميع|الكل)`, `(?:اي|في اي) (?:ساعة|وقت|يوم) (?:يناسب|تناسب|مناسب|مناسبة|${MEET})\\S*`, `الساعة كم (?:${MEET}|نروح|نطلع)`,
    "الوقت المناسب", "(?:نصوت|تصويت|صوتوا) على (?:الوقت|الموعد|اليوم|الساعة)", `${FREE} يوم`,
  ],
  availability_match: [`(?:انت|انتي|انتو|انتم|مين|احد|حد|كلكم) ${FREE}`, `${WHEN} (?:تكون |تكونين |تكونون |بتكون )?${FREE}`, "(?:اي يوم|اي وقت|شو الايام|ايش الايام) (?:يناسب|مناسب|اللي تناسب)\\S*", "الايام المناسبة"],
  add_to_plan: [
    "(?:اضف|اضيف|اضيفوا|ضيف|ضيفها|ضيفه|ضيفوا|نضيف|نضيفها|نضيفه|حط|حطوا|نحط|نحطها) (?:\\S+ ){0,4}(?:(?:الى|على|في|ضمن) (?:ال)?(?:خطة|جدول|برنامج|رحلة|رحلتنا)|لل(?:خطة|جدول|برنامج|رحلة)|لرحلتنا)",
    "(?:نحجز|احجز|احجزوا|لنحجز) (?:هذا|هذه|هاي|هاد|ده|دي)", "(?:نحجزه|نحجزها|احجزه|احجزها)",
  ],
  food: [
    `(?:${WHERE}|${WHAT}|من وين) ${MAY}${EAT}`, `${EAT} (?:${WHERE}|${WHAT}|سوا|معا|مع بعض|برا|بره|الليلة|اليوم|بكرة)`, "نتعشى|نتغدى", "جوعان|جوعانة|جوعانين|جعان|جعانة|جعانين|ميت من الجوع|ميتين من الجوع",
    "مطاعم", "مطعم (?:حلو|كويس|جيد|زين|لذيذ|ممتاز|قريب|منيح|رخيص)", "(?:افضل|احسن) (?:مطعم|اكل|مكان للاكل)", "اكل (?:حلو|طيب|لذيذ|كويس|زين)", "وجبة (?:الغداء|العشاء|الفطور|الافطار)",
  ],
  nightlife: ["(?:ال)?حياة (?:ال)?ليلية", "(?:نادي|ملهى) ليلي|(?:نوادي|ملاهي) ليلية|(?:النوادي|الملاهي) الليلية", "سهرة|السهرة|نسهر", "كوكتيل|كوكتيلات", "(?:ال)?(?:حانة|حانات)", "(?:نروح|نذهب|نطلع|الذهاب|نمشي) (?:(?:الى|على|ع) )?(?:ال)?بار"],
  beach: ["(?:نروح|نذهب|نطلع|نمشي) (?:(?:الى|على|ع) )?(?:البحر|الشاطئ|الشط)", "(?:ال)?شاطئ|(?:ال)?شواطئ", "نسبح|سباحة|السباحة", "سنوركل|سنوركلينج|غوص|الغوص|نغوص", "(?:رحلة|جولة) (?:الى |في )?الجزر"],
  attraction: [
    `${WHAT} ${MAY}(?:نفعل|نعمل|نسوي|نزور|نشوف|نشاهد)`, "(?:نعمل|نسوي|نزور) (?:ايه|شو|ايش|وين)", "اماكن (?:سياحية|حلوة|جميلة|للزيارة|نزورها)", "المعالم|معالم (?:سياحية|تاريخية|المدينة)", "متحف|المتحف|متاحف|المتاحف", "معبد|المعبد|معابد|المعابد", "هل نزور",
  ],
  transport: [
    `${HOW} ${MAY}(?:نصل|نوصل|نروح|نذهب|اصل|اوصل|اروح|الوصول)`, "(?:نحجز|احجز|حجز|ناخذ|ناخد|نطلب|اطلب|نستاجر) (?:تاكسي|سيارة|سيارة اجرة|اوبر|كريم|جراب|باص|حافلة|قطار|طيران|تذكرة|تذاكر|مترو|دراجة)",
    "مواصلات|المواصلات|وسائل النقل", "كم (?:يبعد|تبعد|المسافة)",
  ],
  layover_activity: [
    "ترانزيت", "رحلة (?:متابعة|مواصلة|الربط)", "(?:فترة|وقت|مدة) (?:ال)?توقف", "توقف طويل", `(?:ساعة|ساعات|ساعتين|ساعتان) (?:${NEAR} |ب)المطار`, "(?:اخرج|نخرج|الخروج|اطلع|نطلع|اغادر|نغادر|مغادرة) (?:من )?المطار",
    `${WHAT} ${MAY}(?:افعل|اعمل|اسوي|نفعل|نعمل|نسوي) (?:\\S+ ){0,2}(?:${NEAR} |ب)المطار`,
  ],
  layover_food: [`(?:${EAT}|اكل|الاكل|${PLACE_OF}) (?:\\S+ ){0,3}(?:${NEAR} |ب)المطار`],
  layover_meetup: [`(?:${MEET}|لقاء) (?:\\S+ ){0,3}(?:${NEAR} |ب)المطار`],
  find_place: [
    `${WHERE} ${MAY}(?:اجد|نجد|الاقي|نلاقي|القى|نلقى|اشتري|نشتري|نروح|نذهب|نطلع|نخرج)`, "مكان (?:حلو|جيد|كويس|زين|مناسب|منيح|هادئ) (?:ل\\S+|عشان|علشان)",
    `(?:انصح|تنصح|رشح|اقترح)\\S* (?:\\S+ ){0,2}ب?${PLACE_OF}`,
  ],
  suggest_activity: ["(?:اي|عندكم|عندك|في|فيه|هل من|هل لديكم|هل لديك|هل عندكم) (?:افكار|فكرة|اقتراح|اقتراحات|توصيات)", `(?:ماذا|بماذا|شو|ايش|وش) (?:تقترح|تنصح|تقترحون|تنصحون)\\S*`, "شيء? (?:ممتع|مسلي|حلو)"],
  general_plan: ["خطة (?:الرحلة|السفر|اليوم|الغد|بكرة|نهاية الاسبوع)", "(?:ما|ما هي|شو|ايش|وش|ايه) الخطة", "خط (?:ال)?سير", "(?:برنامج|جدول) (?:الرحلة|اليوم|السفر)", "نخطط (?:ل\\S+|رحلة|سوا|معا)"],
};

/** Arabic is written with or without vowel marks, hamzas and the dots of its last letter: all of it is one spelling here. */
const plainArabic = (text: string): string => withoutVowelMarks(text).replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ئ/g, "ي").replace(/ؤ/g, "و").replace(/ة/g, "ه");

// \b only knows ASCII letters, so the borders of a word are spelled out. Arabic writes "and" and "so" onto the word that follows.
const words = (phrases: readonly string[] | undefined, before = "") =>
  phrases ? new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${before}(?:${phrases.join("|")})(?![\\p{L}\\p{M}\\p{N}])`, "iu") : null;

/** Nobody needs more words to ask the others out; a pasted article is not read to its end. */
const READ = 500;
/** A message with any mark was typed with marks. */
const HAS_MARKS = /[\u0300-\u036F\u0110\u0111]/u;
const HAS_ARABIC = /\p{Script=Arabic}/u;

const compiled = new Map<IntentType, { marked: RegExp | null; plain: RegExp | null; arabic: RegExp | null; korean: RegExp | null; chinese: RegExp | null; japanese: RegExp | null; thai: RegExp | null; romance: RegExp | null }>(); const HAS_KOREAN = /\p{Script=Hangul}/u, HAS_CHINESE = /\p{Script=Han}/u, HAS_JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}]/u, HAS_THAI = /\p{Script=Thai}/u, anywhere = (phrases: readonly string[] | undefined) => (phrases ? new RegExp(phrases.join("|"), "iu") : null);

/** The phrases of one intent, tested like the patterns beside them. */
export function saidInOtherWords(intent: IntentType): { test(message: string): boolean } {
  let own = compiled.get(intent);
  if (!own) {
    own = { marked: words(VIETNAMESE[intent]), plain: words(VIETNAMESE_WITHOUT_MARKS[intent]), arabic: words(ARABIC[intent]?.map(plainArabic), "[وف]?"), korean: anywhere(KOREAN[intent]), chinese: anywhere(CHINESE[intent]), japanese: anywhere(JAPANESE[intent]), thai: anywhere(THAI[intent]), romance: ROMANCE[intent] ? wholeWords(ROMANCE[intent].join("|")) : null };
    compiled.set(intent, own);
  }
  const { marked, plain, arabic, korean, chinese, japanese, thai, romance } = own;
  return {
    test: (message) => {
      const start = message.slice(0, READ).normalize("NFC").replace(/\s+/g, " ");
      if (HAS_ARABIC.test(start)) return arabic?.test(plainArabic(start)) ?? false; if (HAS_KOREAN.test(start) && korean?.test(start)) return true; if (HAS_CHINESE.test(start) && !HAS_JAPANESE.test(start) && chinese?.test(simplified(start))) return true; // and on: a Vietnamese message can name 민수 or 小明
      if ((HAS_JAPANESE.test(start) || HAS_CHINESE.test(start)) && japanese?.test(wantedIn(plainJapanese(start)))) return true; if (HAS_THAI.test(start) && thai?.test(wantedIn(plainThai(start)))) return true; if (romance?.test(wantedIn(plainLatin(start)))) return true; return (HAS_MARKS.test(start.normalize("NFD")) ? marked : plain)?.test(start) ?? false;
    },
  };
}
