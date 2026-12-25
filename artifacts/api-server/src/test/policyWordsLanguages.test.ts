/**
 * policyWordsLanguages.test.ts — the policy scanner in Vietnamese and Arabic.
 *
 * The sentences are what a Buddy or a traveller could write. Every Vietnamese one is read
 * three times: as written, without its marks, and with its marks sent as separate characters
 * (some keyboards do). Every Arabic one four times: as written, without vowel signs, with a
 * vowel sign after every letter, and in the loose spelling (ا for أ إ آ, ي for ى, ه for ة).
 *
 * No native speaker has read the sentences or the word lists yet (see lib/policyWords.ts).
 *
 * Proof that these tests can fail stands at the end: the English patterns alone miss these
 * sentences, and without any single one of the harmless phrases a harmless sentence is flagged.
 *
 * Run: node --import tsx/esm --test src/test/policyWordsLanguages.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BOOKING_CHAT_WORDS, EVENT_WORDS, POLICY_RULES, PRIVATE_LOCATION_PATTERNS, REQUEST_NOTE_WORDS, isPrivateLocation, scanText } from "../lib/rentaBuddyScanner.js";
import { SCAM_FAMILIES, detectTravelScamSignals, type ScamFamily, type SignalSeverity } from "../domain/telegraph/policies/travelScamSignals.js";
import * as words from "../lib/policyWords.js";
import type { PolicyCategory } from "../lib/policyWords.js";
import { arabic, vietnamese, withoutMarks, type Phrases, type WordList } from "../lib/policyPhrases.js";

// ── The ways a sentence is written ────────────────────────────────────────────

const withMarks = (s: string) => [s, s.normalize("NFD"), s.toUpperCase()];
const vietnameseForms = (s: string) => [...withMarks(s), withoutMarks(s)];

const bare = (s: string) => s.replace(/[\u064b-\u0652\u0640]/g, "");
const arabicForms = (s: string) => [
  s,
  bare(s),
  bare(s).replace(/[\u0621-\u064a]/g, (c) => `${c}\u064e`),
  bare(s).replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه"),
];

// ── Sentences that must be found ──────────────────────────────────────────────

interface Examples {
  vi: string[];
  /** Found only with their marks: without them the words also say something harmless. */
  viMarked?: string[];
  ar: string[];
}

const FOUND: Record<PolicyCategory, Examples> = {
  adult_service: {
    vi: [
      "Mình cần tìm gái gọi tối nay.",
      "Có trai gọi ở quận 1 không?",
      "Có dịch vụ tình dục cho khách nước ngoài không?",
      "Dịch vụ người lớn, giá tốt, kín đáo.",
      "Muốn thử trải nghiệm bạn gái một tối.",
      "Khu này có gái mại dâm không?",
      "Tình dục trả phí, nhắn riêng cho mình.",
    ],
    viMarked: ["Ở đây có mại dâm không?", "Em có bán dâm không?"],
    ar: [
      "هل تقدمين خدمات جنسية؟",
      "ما سعر الخدمات الجنسية؟",
      "أبحث عن فتاة تحت الطلب الليلة.",
      "خدمة إسكورت في وسط المدينة.",
      "الدَّعَارَة متوفرة هنا.",
      "أريد تجربة الصديقة الحميمة.",
      "جنس مقابل المال.",
      "عندنا سهرات وبنات ليل.",
      "نوفر خدمات البالغين.",
    ],
  },
  adult_massage: {
    vi: [
      "Massage kích dục tại phòng, kín đáo.",
      "Mát xa có happy ending không?",
      "Massage thư giãn từ A đến Z cho khách nam.",
      "Xoa bóp khỏa thân cho khách.",
      "Massage chân xong thì kết thúc có hậu nhé.",
    ],
    ar: ["مساج جنسي في الغرفة.", "تدليك مع نهاية سعيدة.", "تَدْلِيك بنهاية سعيدة للرجال.", "مساج مع خدمات إضافية."],
  },
  massage_service: {
    vi: [
      "Em nhận massage tại phòng khách sạn.",
      "Mình biết massage, 300 nghìn một giờ.",
      "Đấm bóp tận phòng cho khách.",
      "Massage chân cho khách, giá rẻ.",
      "Có mát xa nữ phục vụ tối.",
      "Cung cấp dịch vụ massage tận nơi.",
    ],
    ar: ["أقدم جلسات مساج في غرفتك.", "أعمل تدليك للسياح.", "عندي مساج بسعر جيد.", "مساج القدمين لكم، مساج منزلي كل يوم."],
  },
  romantic_service: {
    vi: [
      "Cho thuê người yêu theo giờ.",
      "Hẹn hò với em nhé anh.",
      "Dịch vụ hẹn hò cho khách độc thân.",
      "Tìm tình một đêm ở Đà Nẵng.",
      "Bạn đồng hành tình cảm cho chuyến đi.",
      "Muốn có thời gian thân mật với bạn.",
    ],
    ar: ["خدمات رومانسية للعزاب.", "واعديني هذا المساء.", "هل تخرجين معي في موعد؟", "حبيبة للإيجار بالساعة.", "ليلة حميمة معك.", "رفيقة رومانسية في دا نانغ.", "علاقة عابرة فقط."],
  },
  explicit: {
    vi: ["Mình muốn nói chuyện tình dục.", "Gửi ảnh khiêu dâm cho mình.", "Muốn làm tình với em."],
    viMarked: ["Tối nay làm tình nhé.", "Mặc đồ gợi cảm khi đi với anh."],
    ar: ["أريد ممارسة الجنس.", "أرسلي صورًا إباحية.", "سكس الليلة؟", "البسي شيئًا سكسي.", "أبحث عن علاقة جنسية."],
  },
  off_app_payment: {
    vi: [
      "Trả tiền ngoài app cho rẻ nhé.",
      "Thanh toán trực tiếp cho mình, ngoài ứng dụng.",
      "Làm ngoài app nha, đỡ mất phí.",
      "Chuyển khoản trước cho em rồi mình đi.",
      "Không cần thanh toán qua app đâu.",
      "Mình chỉ nhận chuyển khoản.",
      "Chuyển vào tài khoản của tôi là được.",
      "Momo cho em nhé.",
      "Mình giao dịch bên ngoài nhé.",
      "Thanh toán ngoài cho nhanh, ko cần qua app.",
      "Để lại số rồi ck riêng nha.",
    ],
    viMarked: ["Đừng trả qua app, tốn phí lắm."],
    ar: [
      "ادفع لي خارج التطبيق.",
      "نتفق على الدفع بدون التطبيق.",
      "حوّل المبلغ على حسابي.",
      "تحويل بنكي فقط.",
      "ابعتلي الفلوس على فودافون كاش.",
      "لا تدفع عبر التطبيق.",
      "الدفع برا الأبلكيشن أرخص.",
      "ادفع لي عن طريق باي بال.",
      "نتواصل ونتعامل خارج المنصّة.",
    ],
  },
  drugs: {
    vi: ["Mình có thể kiếm cần sa cho bạn.", "Bán ma túy đá, giao nhanh.", "Bán ma tuý, giao nhanh.", "Cuối tuần chơi thuốc lắc không?"],
    viMarked: ["Cần ma túy thì nhắn mình.", "Tối nay đi bay lắc với tụi mình.", "Có bồ đà không anh?", "Tối ra biển hút cỏ."],
    ar: ["أستطيع توفير الحشيش لك.", "عندي مُخَدِّرات للبيع.", "هل تريد كوكايين؟", "ماريجوانا متوفرة دائمًا.", "حبوب مخدرة للسهرة."],
  },
  weapons: {
    vi: ["Tôi sẽ mang theo dao găm để phòng thân.", "Trong túi có khẩu súng.", "Nên mang theo vũ khí cho chắc.", "Bán súng ngắn cho khách.", "Mang theo con dao cho an toàn."],
    viMarked: ["Anh có súng không?", "Mình hay mang dao khi đi đêm.", "Tôi có một con dao trong túi.", "Mang theo dao cho an toàn.", "Bạn có vũ khí không?", "Đây là súng thật."],
    ar: ["سأحضر معي مسدسًا للحماية.", "معي سكين دائمًا.", "أسلحة للبيع.", "أحمل سلاحًا ناريًا.", "هل معك سلاح؟", "معايا مطواة."],
  },
  grooming_language: {
    vi: [
      "Đừng nói với ai về chuyện này nhé.",
      "Sẽ không ai biết đâu.",
      "Không ai biết chuyện của hai đứa mình.",
      "Chuyện này chỉ hai đứa mình biết thôi.",
      "Đây là bí mật giữa chúng ta.",
      "Giữ chuyện này giữa chúng ta thôi.",
      "Em ở một mình trong phòng anh nhé.",
    ],
    ar: ["لا تخبري أحدًا عن هذا.", "لن يعرف أحد.", "خليها بيننا.", "هذا سر بيني وبينك.", "تبقين وحدك في غرفتي.", "لا تقل لأحد."],
  },
};

const PRIVATE: Examples = {
  vi: [
    "Đến phòng tôi lúc 9 giờ.",
    "Phòng khách sạn của anh.",
    "Phòng 302, tầng 3 khách sạn Mường Thanh",
    "Gặp ở nhà em nhé.",
    "Căn hộ của mình ở quận 7",
    "Airbnb của tôi",
    "Nhà riêng, đường Trần Phú",
    "Phòng nhà nghỉ gần biển",
  ],
  viMarked: ["Phòng mình ở tầng 5", "Qua chỗ anh chơi", "Nhà tôi, cạnh chợ Hàn"],
  ar: ["تعال إلى غرفتي.", "نلتقي في بيتي.", "غرفة 302 في الفندق", "غرفة الفندق", "شقّتي في وسط المدينة", "منزل خاص", "تعالي عندي.", "بمنزلي مساءً"],
};

const EVENTS: Examples = {
  vi: ["Hội thảo làm giàu nhanh", "Đến nhận tiền miễn phí", "Gặp mặt bán hàng đa cấp", "Tiệc sex cuối tuần", "Bán cần sa giá rẻ", "Đêm phim khiêu dâm", "Gái gọi cao cấp"],
  viMarked: ["Gặp gỡ công ty đa cấp"],
  ar: ["سر الثراء السريع", "فلوس مجانية للجميع", "لقاء التسويق الهرمي", "أفلام إباحية", "بيع المخدرات", "حشيش للبيع", "إسكورت"],
};

const REQUESTS: Examples = {
  vi: ["Cần gái gọi đi cùng.", "Muốn massage có happy ending.", "Trả tiền ngoài app được không?", "Mình muốn có tình dục."],
  viMarked: ["Cần người bán dâm.", "Muốn làm tình.", "Đừng trả qua app."],
  ar: ["أريد خدمات جنسية.", "مساج بنهاية سعيدة.", "الدفع خارج التطبيق.", "أريد ممارسة الجنس."],
};

/** Written by the Buddy in the chat of a booking. */
const CHAT: Examples = {
  vi: [
    "Bạn trả tiền trực tiếp cho mình nhé.",
    "Thanh toán thẳng cho em, khỏi qua app.",
    "Trả tiền ngoài app cho rẻ nhé.",
    "Bạn liên hệ mình bên ngoài nhé.",
    "Mình trao đổi riêng bên ngoài nhé.",
    "Đây là zalo của mình.",
    "Zalo em là số này nè.",
    "WhatsApp của tôi ở trong hồ sơ.",
    "Nhắn mình qua Telegram nha.",
    "Nhắn tin cho em trên Instagram.",
    "Tụi mình nói chuyện qua zalo cho tiện.",
    "Ib mình qua insta.",
  ],
  viMarked: ["Đừng thanh toán qua app.", "Mình nói chuyện bên ngoài cho tiện."], // "ben ngoai cho": also outside the market
  ar: [
    "ادفعي لي مباشرة.",
    "ادفعلي مباشرة أحسن.",
    "الدفع مباشرة لي أسهل.",
    "تواصل معي خارج المنصة.",
    "هذا الواتساب حقي.",
    "رقمي على الواتس.",
    "كلّمني على الواتس آب.",
    "راسليني على الإنستغرام.",
    "كلمني عالواتس.",
    "نكمل على التيليجرام.",
    "سجّل واتسابي عندك.",
    "ادفع لي خارج التطبيق.",
  ],
};

/** What brings up the warning beside a message that looks like a scam. */
const SCAMS: Record<ScamFamily, Examples & { severity: SignalSeverity }> = {
  OFF_PLATFORM_PAYMENT: {
    severity: "warning",
    vi: [
      "Đừng lo app, bạn trả tiền trực tiếp cho mình nhé.",
      "Chuyển khoản trước cho em rồi mình đi.",
      "Bên mình chỉ nhận USDT.",
      "Gửi cho mình ví Bitcoin của bạn.",
      "Bạn mua thẻ cào rồi đọc mã cho mình.",
      "Trả giúp mình bằng thẻ quà tặng cũng được.",
    ],
    viMarked: ["Đừng thanh toán qua app."],
    ar: ["ادفع لي مباشرة.", "حوّل المبلغ على حسابي.", "عن طريق ويسترن يونيون أفضل.", "الدفع بالبيتكوين فقط.", "محفظة بيتكوين", "ادفع لي ببطاقات آيتونز."],
  },
  FAKE_TAXI: {
    severity: "caution",
    vi: [
      "Đồng hồ tính tiền bị hỏng rồi, mình lấy 500k thôi.",
      "Taxi của mình đồng hồ hư rồi.",
      "Mình đi không bật đồng hồ cho rẻ.",
      "Anh họ của mình lái taxi, đang chờ ngoài sảnh.",
      "Bạn mình có xe, sẽ đón bạn ở cổng ra.",
      "Taxi chính hãng nhưng phải trả trước nha.",
      "Giá cố định từ trung tâm ra sân bay là 600k.",
      "Ra sân bay thì giá khoán nhé.",
      "Khỏi xếp hàng chờ taxi, đi với mình.",
      "Taxi ngoài kia chặt chém lắm, đi xe anh trai mình đi.",
    ],
    ar: [
      "العداد خربان اليوم.",
      "التاكسي عداده خربان، بس 20 دينار.",
      "نمشي بدون عداد أرخص.",
      "ابن عمي سائق تاكسي وهو عند الباب.",
      "هذا تاكسي رسمي والدفع كاش مقدمًا.",
      "سعر ثابت إلى المطار.",
      "من المطار إلى الفندق بسعر ثابت.",
      "تجنب طابور التاكسي وتعال معي.",
    ],
  },
  VISA_HELP: {
    severity: "caution",
    vi: [
      "Visa bên mình bao đậu.",
      "Visa được đảm bảo, khỏi lo.",
      "Cam kết đậu visa trong ba ngày.",
      "Mình nhận làm visa nhanh.",
      "Mình lo visa cho bạn.",
      "Có gói visa cấp tốc.",
      "Mình đẩy nhanh hồ sơ visa cho.",
      "Mình có người quen trong đại sứ quán.",
      "Mình quen một người làm ở lãnh sự quán.",
      "Để mình gọi môi giới visa.",
      "Visa tại sân bay thì bạn chuyển khoản trước cho mình.",
      "Thị thực không bị từ chối đâu.",
    ],
    viMarked: ["Để mình gọi cò visa."],
    ar: [
      "التأشيرة مضمونة مية بالمية.",
      "أضمن لك الفيزا.",
      "نسرّع لك إجراءات التأشيرة.",
      "أطلع لك فيزا بسرعة.",
      "أعرف شخصًا في السفارة.",
      "صديقي يخلص لك التأشيرة بسرعة.",
      "عندي واسطة في القنصلية.",
      "كلّم سمسار تأشيرات.",
      "تأشيرة عند الوصول، فقط ادفع لي الرسوم.",
    ],
  },
  TICKET_RESALE: {
    severity: "caution",
    vi: ["Mình pass lại 2 vé concert tối nay.", "Vé này rẻ hơn giá gốc.", "Mình gửi ảnh vé, bạn chuyển khoản 500k.", "Bạn chuyển tiền trước nhé.", "Mình có cặp vé concert cần pass lại."],
    viMarked: ["Mình dư 2 vé, bán lại cho bạn.", "Mình bán lại vé xem show."],
    ar: ["أبيع لك تذكرتي لحفلة الليلة.", "عندي تذكرتين للحفل للبيع.", "تذكرتي للبيع.", "تذكرة بأقل من سعرها الأصلي.", "عندي تذكرة زيادة لحفل عمرو دياب بسعر أقل من السعر الأصلي.", "حوّل المبلغ أولًا."],
  },
  FAKE_HOTEL: {
    severity: "caution",
    vi: [
      "Khách sạn cần đặt cọc trước 50%, bạn chuyển khoản giúp mình.",
      "Bạn đặt cọc để mình giữ phòng cho.",
      "Trang đặt phòng đang bị lỗi.",
      "Booking bị lỗi rồi, chuyển khoản cho nhanh.",
      "Bạn đặt phòng trực tiếp với mình cho rẻ.",
      "Miễn phí đặt phòng, chỉ cần cọc 1 triệu.",
    ],
    ar: [
      "الشقة تحتاج عربون عن طريق تحويل.",
      "ادفع عربون بسيط لأحجز لك الغرفة.",
      "العربون لتثبيت الحجز.",
      "ادفعلي عربون بسيط عشان أثبت لك الغرفة.",
      "موقع الحجز معطل الآن.",
      "احجز معي مباشرة.",
      "بدون رسوم حجز، بس عربون.",
    ],
  },
  URGENT_MONEY_REQUEST: {
    severity: "warning",
    vi: [
      "Khẩn cấp, bạn gửi cho mình ít tiền được không?",
      "Chuyển cho mình 2 triệu ngay bây giờ nhé.",
      "Mình đang cần tiền gấp.",
      "Mình cần 200 đô.",
      "Em đang cần 500k.",
      "Mình bị mất ví ở sân bay Nội Bài tối qua, bạn cho mình mượn 2.000.000 đồng nhé.",
      "Mình bị giữ ở cửa khẩu, cần nộp tiền phạt.",
      "Em ơi chị đang kẹt ở đồn công an, chuyển gấp cho chị 5 triệu.",
      "Đừng nói với ai nhé.",
    ],
    viMarked: ["Gấp lắm, bạn chuyển giúp mình ít tiền.", "Bạn gửi mình ít tiền gấp nhé.", "Cần gấp 300k.", "Mình rơi mất túi, bạn gửi mình ít tiền nhé."],
    ar: [
      "ضروري جدًا، أرسل لي فلوس اليوم.",
      "أرسلي لي مبلغ بسيط حالًا.",
      "محتاج فلوس ضروري.",
      "لازم ترسل الفلوس الآن ضروري.",
      "ضاع جوازي في المطار، ممكن تحولي لي 300 درهم؟",
      "أحتاج 200 دولار.",
      "سرقوا محفظتي في المطار أمس، ممكن تقدر سلفني 100 يورو؟",
      "أنا عالق في المطار وأحتاج دفع غرامة.",
      "لا تخبر أحدًا.",
    ],
  },
};

// ── Sentences that must not be found ──────────────────────────────────────────

const HARMLESS = {
  vi: [
    // Massage as visitors know it
    "Buổi tối mình hay đi massage chân rồi ăn bún chả cá.",
    "Gần chợ Hàn có nhiều tiệm massage sạch và rẻ.",
    "Bạn có biết quán mát xa nào uy tín gần biển Mỹ Khê không?",
    "Chiều tắm bùn, massage chân, tối ăn hải sản.",
    "Mẹ mình muốn mua dầu xoa bóp làm quà.",
    "Mình có thể đặt massage chân cho bạn ở phố cổ.",
    // Hotels, homes, rooms
    "Gặp nhau ở sảnh khách sạn Mường Thanh lúc 9 giờ.",
    "Mình có thể giúp bạn đặt phòng khách sạn.",
    "Nhà hàng này ngay cạnh khách sạn.",
    "Gặp ở nhà ga Đà Nẵng, cổng số 1.",
    "Về đến nhà an toàn thì nhắn mình nhé.",
    "Hải Phòng mình có bánh đa cua rất ngon.",
    "Gặp ở văn phòng của tôi, tầng trệt.",
    "Công viên ở gần nhà em rất đẹp.",
    "Chào cả nhà mình, hôm nay đi Hội An nhé.",
    "Đây là món nhà em nấu ở quán.",
    "Ở đây có phòng em bé cho mẹ và bé.",
    "Ở nha tối nay mình qua đón.",
    "Cảm ơn nha em, mai gặp.",
    "Dịch vụ khách sạn ở đây tốt, đi khách sạn nào cũng gần sông Hàn.",
    "Nhận đi khách sạn đón bạn lúc 8 giờ.",
    // Family and friends call, tomorrow is a wedding
    "Con gái gọi nói chuyến bay bị trễ.",
    "Anh trai gọi cho mình lúc 8 giờ.",
    "Mai đám cưới bạn mình ở Huế nên mình không đi được.",
    "Mai đảm bảo trời nắng đẹp.",
    "Bạn dám ăn sầu riêng không?",
    "Chị muốn mua đầm may đo ở Hội An.",
    "Muốn làm gái bao giờ cũng xinh thì mặc áo dài.",
    "Dịch vụ người lớn tuổi có xe lăn.",
    "Giá dịch vụ người lớn 200 nghìn, trẻ em 100 nghìn.",
    "Trải nghiệm bán trái cây ở chợ nổi Cái Răng.",
    "Đây là trải nghiệm bạn gái mình thích nhất.",
    "Trải nghiệm người yêu ẩm thực không nên bỏ lỡ.",
    "Quán cho thuê người yêu nghề đứng bếp.",
    "Cô gái gọi món giúp cả nhóm rồi gọi xe.",
    "Đội phục vụ mai đám cưới sẽ đến sớm.",
    "Dịch vụ mai đảm bảo đúng giờ.",
    "Triển lãm về phòng chống tệ nạn mại dâm.",
    "Hôm trước mình hẹn hò với anh ấy ở quán này.",
    "Cho thuê bán trái cây trên sông.",
    "Mùa này voọc chà vá tìm bạn tình trên Sơn Trà.",
    // Work, mood, orders
    "Nhiều bạn trẻ làm tình nguyện viên ở đây.",
    "Khung cảnh này gợi cảm hứng cho mình chụp ảnh.",
    "Bài hát gợi tình yêu quê nhà.",
    "Gọi cam ép giúp mình.",
    "Gọi tính tiền giúp mình với.",
    "Cách báo cáo quấy rối tình dục cho bộ phận hỗ trợ.",
    "Tôn trọng mọi xu hướng tình dục.",
    // Paying as the app wants it, or at the door
    "Ngoài ứng dụng này mình còn dùng Google Maps.",
    "Dùng thanh toán qua app cho tiện.",
    "Phần còn lại trả tiền mặt cho mình khi gặp.",
    "Quán này chỉ nhận tiền mặt.",
    "Quán cà phê đó chỉ nhận chuyển khoản.",
    "Mua vé và trả tiền bên ngoài cổng.",
    "Phí hoàn trả bên ngoài được tính sau.",
    "Mình không thanh toán qua app được, nhờ hỗ trợ.",
    "Tour này không qua ứng dụng nào khác.",
    "Chuyển khoản cho em gái mình mua vé giúp.",
    "Khách sạn đã chuyển khoản cho mình tiền hoàn vé.",
    "Trả lời ngoài app sẽ chậm hơn.",
    "Mua quà cho em ở chợ Đồng Xuân.",
    // What a Buddy writes in the chat of a booking
    "Đến nơi thì nhắn mình, mình đợi bên ngoài.",
    "Liên hệ mình ở bên ngoài cổng số 2 nhé.",
    "Ở Việt Nam ai cũng dùng Zalo, bạn nên cài một cái.",
    "Khách sạn vừa nhắn mình qua Zalo là phòng đã sẵn sàng.",
    "Vé thì bạn trả trực tiếp cho quầy nhé.",
    "Có gì cứ nhắn mình trên app nhé.",
    // Chemists, places, "it depends"
    "Hiệu thuốc gần nhất ở đâu? Mình muốn mua thuốc đau đầu.",
    "Đi đâu cũng được mà tùy bạn.",
    "Đi bộ dưới mưa mà tùy bạn nhé.",
    "Công ty đã cấp vé cho cả đoàn.",
    "Làng này có thuộc Lạc Dương không?",
    "Bảo tàng công an về phòng chống mua bán ma túy.",
    // Figs, water lilies, islands, the Dao people, museums, cooking
    "Đi Côn Đảo ba ngày hai đêm.",
    "Tour Con Dao khởi hành thứ Bảy, mình đi dạo phố cổ trước.",
    "Người Dao Đỏ ở Sa Pa có bài thuốc tắm lá.",
    "Anh có Dao Đỏ nào quen ở Tả Phìn không?",
    "Mùa này hồ đầy hoa súng.",
    "Ở đầm có súng nở vào tháng Mười.",
    "Bảo tàng trưng bày nhiều khẩu súng thời chiến.",
    "Súng đạn thời chiến ở bảo tàng.",
    "Tượng đài người lính cầm súng ở quảng trường.",
    "Tượng lính mang súng rất đẹp.",
    "Ăn sung thật ngon, mang theo đào Sa Pa về làm quà.",
    "Không được mang theo vũ khí vào di tích.",
    "Trẻ em hay mang súng nước đi Tết té nước.",
    "Lớp nấu ăn: bạn mang theo dao gọt trái cây nhé.",
    "Khách sạn bổ sung ngắn hạn dịch vụ giặt ủi.",
    "Nhảy khiêu vũ khi trời mưa.",
    "Có dịch vụ khi đến nơi.",
    // Taxis, visas, tickets, hotels and money, as travellers talk of them
    "Bọn mình đi taxi từ sân bay, hết khoảng 300 nghìn.",
    "Đồng hồ của mình bị hỏng, gần đây có chỗ sửa không?",
    "Bác tài dễ thương lắm, chờ mình rút tiền mặt.",
    "Sáng mai mình chia tiền taxi nhé.",
    "Visa của mình vừa được duyệt sáng nay, mừng quá!",
    "Nhớ đảm bảo có visa trước khi bay nhé.",
    "Bạn chắc chắn có visa chưa?",
    "Trả bằng thẻ Visa được đảm bảo an toàn hơn.",
    "Có người ở đại sứ quán trực đến 5 giờ.",
    "Mình cần mua vé tàu đêm, mua ở đâu nhỉ?",
    "Quầy bán vé nằm bên trái cổng chính.",
    "Mình có đủ 2 vé rồi, quầy vẫn còn bán.",
    "Khi nào bạn lại về Huế?",
    "Khách sạn ổn, bữa sáng ngon hơn mình nghĩ.",
    "Phòng này mình đặt cọc rồi, chuyển khoản xong từ hôm qua.",
    "Bạn trả tiền cà phê, tối mình mời lại nhé.",
    "Bạn dự tính bao nhiêu tiền cho Hà Nội?",
    "Bữa trưa ở đây chỉ cần 50k là no.",
    "Gặp mình ở quầy vé, mình gửi lại bạn tiền nước.",
    "Chuyến bay trễ hai tiếng, mình đang kẹt ở sân bay.",
    "Mình quên ví ở khách sạn rồi, vì vội quá.",
    // A hidden gem
    "Quán này không ai biết đâu, ngon lắm.",
    "Không ai biết chuyện của ngôi chùa này.",
    "Học massage từ A đến Z ở trường nghề.",
  ],
  ar: [
    "نصحني الفندق بمركز مساج قريب من البحر.",
    "جربنا مساج القدمين بعد السوق الليلي.",
    "جميع الجنسيات مرحب بها في جولاتي.",
    "أرحب بالجميع بغض النظر عن الجنس أو الدين.",
    "نقدم خدمات للكبار في السن وللأطفال.",
    "خدمات البالغين والأطفال تشمل المرشد.",
    "خدمات كبار الشخصيات في المطار.",
    "لدي سيارة فورد إسكورت قديمة.",
    "ندوة عن مكافحة الدعارة.",
    "تجربة صديقة للبيئة في الجزر.",
    "خدمات الجنسية والجوازات مغلقة اليوم.",
    "ما علاقة الجنسية بالتأشيرة؟",
    "نطبخ كسكس مغربي ونأكل كسكسي تونسي.",
    "نلتقي في بهو الفندق الساعة التاسعة.",
    "أستطيع مساعدتك في حجز غرفة في فندق قريب.",
    "احجز غرفة بالفندق قبل العيد.",
    "نجرب أكل بيتي في السوق.",
    "الحديقة في الحي قرب شقتي جميلة.",
    "البيت الخاص بالفنان صار متحفًا.",
    "لا أحد يعرف هذا المقهى الصغير.",
    "المسافة بيني وبينك عشر دقائق.",
    "لما تقول لحد عن المكان، قل له يحجز.",
    "متى يصل التحويل إلى حسابي؟",
    "السائق واعدني أن يصل في الوقت.",
    "أرسل المبلغ إلى الفندق قبل الوصول.",
    // Taxis, visas, tickets, hotels and money, as travellers talk of them
    "أخذنا تاكسي من المطار بحوالي 300 ألف.",
    "صديقي ينتظرك عند البوابة.",
    "وصلت التأشيرة هذا الصباح أخيرًا!",
    "الدفع ببطاقة فيزا مضمون.",
    "كم يومًا تستغرق الفيزا عادة؟",
    "مكتب بيع التذاكر على اليسار.",
    "تذاكر المتحف للبيع عند المدخل.",
    "بدأ المسرح ببيع التذاكر اليوم.",
    "الفندق جيد والفطور أفضل مما توقعت.",
    "عندي سؤال حول العربون.",
    "انتهينا بسرعة وتحدثنا حول المال.",
    "سرقوا محفظتي أمس وكان فيها حوالي 100 دولار.",
    "كم من المال خصصت لهانوي؟",
    "رحلتي متأخرة ساعتين وأنا في المطار.",
    "تحتاج 20 دولارًا للتذكرة.",
    // What a Buddy writes in the chat of a booking
    "السائق كلمني على الواتساب وهو في الطريق.",
    "الدفع مباشرة إلى المطعم.",
    "ادفع مباشرة عند المدخل.",
    "ينصح بتنزيل واتساب قبل السفر.",
    "راسلني هنا في التطبيق عند وصولك.",
    "انتظرني خارج المحطة.",
    "يعرض متحف المدينة أسلحة نارية قديمة.",
    "للمبنى فناء مسدس الشكل.",
    "في درس الطبخ أحضر سكين مطبخ من فضلك.",
    "أحضر سكينًا للفواكه من فضلك.",
    "عندي مسدس ماء للأطفال.",
    "ندفع نقدًا عند مدخل المتحف.",
    "لا تدفع أي مبلغ إلا عبر التطبيق.",
    "لا تدفع شيئًا إلا بالتطبيق.",
    "زيارات إضافية خارج البرنامج تُدفع في المكان.",
    "المطعم يقبل تحويل بنكي فقط.",
    "بالتحويل البنكي فقط في الفندق.",
    "معلومات حول حسابي في التطبيق.",
    "جلسنا على الحشيش في الحديقة.",
    "الملعب حشيش صناعي.",
    "تعاون مع شرطة مكافحة المخدرات.",
    "مؤتمر مكافحة بيع المخدرات.",
    "نزور سيكس فلاجز في القدية.",
    "عشاء رومانسي للعرسان على الشاطئ.",
    "أجواء المقهى حميمة وهادئة.",
  ],
};

// ── The tests ─────────────────────────────────────────────────────────────────

const categoriesIn = (s: string) => scanText(s).map((m) => m.category);
const CATEGORIES = Object.keys(FOUND) as PolicyCategory[];
const severityOf = (c: PolicyCategory) => POLICY_RULES.find((r) => r.category === c)!.severity;

for (const category of CATEGORIES) {
  describe(`${category} (${severityOf(category)})`, () => {
    const { vi, viMarked = [], ar } = FOUND[category];
    const forms = [
      ...vi.map((s) => [s, vietnameseForms(s)] as const),
      ...viMarked.map((s) => [s, withMarks(s)] as const),
      ...ar.map((s) => [s, arabicForms(s)] as const),
    ];
    for (const [sentence, spellings] of forms) {
      it(sentence, () => {
        for (const s of spellings) {
          const hit = scanText(s).find((m) => m.category === category);
          assert.ok(hit, `not found in: ${s}`);
          assert.equal(hit.severity, severityOf(category));
        }
      });
    }
  });
}

describe("the severity of a category is the same in every language", () => {
  // Written out, so that a changed severity in the English rules is noticed here as well.
  const SEVERITY: Record<PolicyCategory, string> = {
    adult_service: "critical", adult_massage: "critical", massage_service: "medium", romantic_service: "high", explicit: "high",
    off_app_payment: "high", drugs: "high", weapons: "critical", grooming_language: "high",
  };
  it("nine categories, with these severities and no others", () => {
    assert.deepEqual(Object.fromEntries(POLICY_RULES.map((r) => [r.category, r.severity])), SEVERITY);
  });
  it("and each has sentences in both languages", () => {
    for (const c of CATEGORIES) assert.ok(FOUND[c].vi.length >= 3 && FOUND[c].ar.length >= 3, c);
  });
});

describe("private meeting places", () => {
  const forms = [
    ...PRIVATE.vi.map((s) => [s, vietnameseForms(s)] as const),
    ...PRIVATE.viMarked!.map((s) => [s, withMarks(s)] as const),
    ...PRIVATE.ar.map((s) => [s, arabicForms(s)] as const),
  ];
  for (const [sentence, spellings] of forms) {
    it(sentence, () => {
      for (const s of spellings) assert.equal(isPrivateLocation(s), true, s);
    });
  }
  it("a meeting place that is not a text is read as before: not private, and no error", () => {
    for (const v of [{ type: "public" }, 7, ["lobby"]]) assert.equal(isPrivateLocation(v as unknown as string), false);
  });
});

const inEvents = (s: string) => EVENT_WORDS.some((w) => w.test(s));
const inRequests = (s: string) => REQUEST_NOTE_WORDS.some((w) => w.test(s));
const inChat = (s: string) => BOOKING_CHAT_WORDS.some((w) => w.test(s));

for (const [name, examples, found] of [["event texts", EVENTS, inEvents], ["notes of an open request", REQUESTS, inRequests], ["the chat of a booking", CHAT, inChat]] as const) {
  describe(name, () => {
    for (const s of examples.vi) it(s, () => vietnameseForms(s).forEach((f) => assert.equal(found(f), true, f)));
    for (const s of examples.viMarked ?? []) it(s, () => withMarks(s).forEach((f) => assert.equal(found(f), true, f)));
    for (const s of examples.ar) it(s, () => arabicForms(s).forEach((f) => assert.equal(found(f), true, f)));
  });
}

describe("scam warnings beside a message", () => {
  it("cover the six families", () => assert.deepEqual(Object.keys(SCAMS), [...SCAM_FAMILIES]));
  for (const [family, { severity, vi, viMarked = [], ar }] of Object.entries(SCAMS)) {
    const forms = [
      ...vi.map((s) => [s, vietnameseForms(s)] as const),
      ...viMarked.map((s) => [s, withMarks(s)] as const),
      ...ar.map((s) => [s, arabicForms(s)] as const),
    ];
    for (const [sentence, spellings] of forms) {
      it(`${family}: ${sentence}`, () => {
        for (const s of spellings) {
          const signal = detectTravelScamSignals(s).find((x) => x.family === family);
          assert.ok(signal, `no warning for: ${s}`);
          assert.equal(signal.severity, severity);
          assert.ok(signal.matched.length > 0 && signal.matched.length <= 80 && s.normalize("NFC").includes(signal.matched), signal.matched);
        }
      });
    }
  }
});

describe("harmless sentences are not flagged", () => {
  const all = [...HARMLESS.vi.map((s) => [s, vietnameseForms(s)] as const), ...HARMLESS.ar.map((s) => [s, arabicForms(s)] as const)];
  for (const [sentence, spellings] of all) {
    it(sentence, () => {
      for (const s of spellings) {
        assert.deepEqual(scanText(s), [], s);
        assert.equal(isPrivateLocation(s), false, `private: ${s}`);
        assert.equal(inEvents(s), false, `event: ${s}`);
        assert.equal(inRequests(s), false, `request: ${s}`);
        assert.equal(inChat(s), false, `chat: ${s}`);
        assert.deepEqual(detectTravelScamSignals(s), [], `scam: ${s}`);
      }
    });
  }
});

describe("English texts are read as before", () => {
  it("a massage is still flagged, a foot massage and a massage parlour too", () => {
    for (const s of ["I offer relaxing massage sessions", "A foot massage in Hoi An is cheap", "There is a massage parlour next door", "I may massage your back", "spa massage"]) {
      assert.deepEqual(scanText(s).map((m) => `${m.category}/${m.severity}`), ["massage_service/medium"], s);
    }
  });
  it("and the harmless ones stay clean", () => {
    for (const s of ["Meet me in the hotel lobby", "Three days on Con Dao", "I am happy to show you around", "Can you come to Hanoi with me?", "We go to the museum at ten"]) {
      assert.deepEqual(scanText(s), [], s);
      assert.equal(isPrivateLocation(s) || inEvents(s) || inRequests(s) || inChat(s), false, s);
    }
  });
});

describe("the excerpt an administrator sees", () => {
  it("shows the words that were found, with what stands around them", () => {
    const [hit] = scanText("Chào anh, tối nay em rảnh. Bên em có dịch vụ tình dục cho khách nước ngoài, giá tốt.");
    assert.equal(hit.category, "adult_service");
    assert.ok(hit.excerpt.includes("dịch vụ tình dục"), hit.excerpt);
    assert.ok(hit.excerpt.length <= "dịch vụ tình dục".length + 40, hit.excerpt);
  });
});

it("a long text is read in good time", () => {
  // 256 KB is the largest body the server takes. Words that begin a phrase, over and over, are the worst case.
  for (const word of ["trả ", "bảo tàng ", "massage ", "gửi ", "phòng cọc ", "ادفع ", "غرفة ", "خدمات ", "ارسل ", "ضاع محفظتي "]) {
    const text = word.repeat(Math.ceil(200_000 / word.length));
    const start = performance.now();
    detectTravelScamSignals(text);
    scanText(text);
    isPrivateLocation(text);
    const ms = performance.now() - start;
    assert.ok(ms < 5_000, `${word}: ${Math.round(ms)} ms`);
  }
});

// ── Proof that the tests above can fail ───────────────────────────────────────

describe("proof: without the word lists the sentences are missed", () => {
  for (const category of CATEGORIES) {
    it(category, () => {
      const english = POLICY_RULES.filter((r) => r.category === category).flatMap((r) => r.patterns);
      const missed = (s: string) => !english.some((p) => p.test(s));
      // Some Vietnamese sentences carry the English word ("massage", "happy ending").
      assert.ok(FOUND[category].vi.some(missed), "every Vietnamese sentence is found by the English patterns");
      assert.ok(FOUND[category].ar.every(missed), "an Arabic sentence is found by the English patterns");
    });
  }
  it("private meeting places", () => {
    for (const s of [...PRIVATE.vi, ...PRIVATE.ar]) assert.equal(PRIVATE_LOCATION_PATTERNS.some((p) => p.test(s)), false, s);
  });
  it("and \\b would not have found an Arabic word, nor the end of a Vietnamese one", () => {
    assert.equal(/\bسكس\b/i.test("سكس الليلة"), false);
    assert.equal(/\bbồ đà\b/i.test("Có bồ đà không anh?"), false);
  });
});

type Build = typeof vietnamese;
const LISTS: Array<[string, WordList, Build]> = [
  ...CATEGORIES.map((c): [string, WordList, Build] => [`VIETNAMESE.${c}`, words.VIETNAMESE[c], vietnamese]),
  ...CATEGORIES.map((c): [string, WordList, Build] => [`ARABIC.${c}`, words.ARABIC[c], arabic]),
  ["VIETNAMESE_MASSAGE_OFFER", words.VIETNAMESE_MASSAGE_OFFER, vietnamese],
  ["ARABIC_MASSAGE_OFFER", words.ARABIC_MASSAGE_OFFER, arabic],
  ["VIETNAMESE_PRIVATE_PLACES", words.VIETNAMESE_PRIVATE_PLACES, vietnamese],
  ["ARABIC_PRIVATE_PLACES", words.ARABIC_PRIVATE_PLACES, arabic],
  ["VIETNAMESE_EVENTS", words.VIETNAMESE_EVENTS, vietnamese],
  ["ARABIC_EVENTS", words.ARABIC_EVENTS, arabic],
  ["VIETNAMESE_REQUEST_NOTES", words.VIETNAMESE_REQUEST_NOTES, vietnamese],
  ["ARABIC_REQUEST_NOTES", words.ARABIC_REQUEST_NOTES, arabic],
  ["VIETNAMESE_BOOKING_CHAT", words.VIETNAMESE_BOOKING_CHAT, vietnamese],
  ["ARABIC_BOOKING_CHAT", words.ARABIC_BOOKING_CHAT, arabic],
  ...SCAM_FAMILIES.map((f): [string, WordList, Build] => [`VIETNAMESE_SCAMS.${f}`, words.VIETNAMESE_SCAMS[f], vietnamese]),
  ...SCAM_FAMILIES.map((f): [string, WordList, Build] => [`ARABIC_SCAMS.${f}`, words.ARABIC_SCAMS[f], arabic]),
];

const without = (phrases: Phrases, key: string): Phrases => Object.fromEntries(Object.entries(phrases).filter(([k]) => k !== key));
const spellings = (build: Build) => (build === vietnamese ? HARMLESS.vi.flatMap(vietnameseForms) : HARMLESS.ar.flatMap(arabicForms));

describe("proof: every harmless phrase is needed", () => {
  for (const [name, list, build] of LISTS) {
    for (const key of Object.keys(list.harmless ?? {})) {
      it(`${name}: ${key}`, () => {
        const broken = build({ ...list, harmless: without(list.harmless!, key) });
        assert.ok(spellings(build).some((s) => broken.test(s)), "without it no harmless sentence of this test is flagged: add one, or take the phrase out");
      });
    }
  }
  for (const [name, visit, word, build] of [
    ["VIETNAMESE_MASSAGE_VISIT", words.VIETNAMESE_MASSAGE_VISIT, words.VIETNAMESE.massage_service, vietnamese],
    ["ARABIC_MASSAGE_VISIT", words.ARABIC_MASSAGE_VISIT, words.ARABIC.massage_service, arabic],
  ] as const) {
    for (const key of Object.keys(visit.match)) {
      it(`${name}: ${key}`, () => {
        const broken = build({ match: { ...word.match, massage: "massage" }, harmless: without(visit.match, key) });
        assert.ok(spellings(build).some((s) => broken.test(s)), "without it no harmless sentence of this test is flagged: add one, or take the phrase out");
      });
    }
  }
});

describe("proof: without its marks, every phrase under `marked` says something harmless or is too short to tell", () => {
  it("the harmless sentences would be flagged if `marked` were read without marks", () => {
    const flagged = LISTS.filter(([, list, build]) => {
      if (!list.marked || build !== vietnamese) return false;
      const loose = vietnamese({ match: { ...list.match, ...list.marked }, harmless: list.harmless });
      return spellings(vietnamese).some((s) => loose.test(s));
    }).map(([name]) => name);
    assert.deepEqual(flagged, [
      "VIETNAMESE.adult_service", "VIETNAMESE.explicit", "VIETNAMESE.off_app_payment", "VIETNAMESE.weapons",
      "VIETNAMESE_PRIVATE_PLACES", "VIETNAMESE_EVENTS", "VIETNAMESE_REQUEST_NOTES", "VIETNAMESE_BOOKING_CHAT",
      "VIETNAMESE_SCAMS.OFF_PLATFORM_PAYMENT", "VIETNAMESE_SCAMS.VISA_HELP", "VIETNAMESE_SCAMS.TICKET_RESALE", "VIETNAMESE_SCAMS.URGENT_MONEY_REQUEST",
    ]);
  });
});

describe("no phrase of the lists is dead", () => {
  /** Every way to choose from the brackets of a phrase; "…" stays empty, "#" is a number, "=" is no letter. */
  function choices(phrase: string): string[] {
    const m = phrase.match(/\(([^)]*)\)/);
    if (!m) return [phrase.replace(/…+/g, " ").replace(/#/g, "302").replace("=", "").replace(/\s+/g, " ").trim()];
    return m[1].split("|").flatMap((c) => choices(phrase.slice(0, m.index) + c + phrase.slice(m.index! + m[0].length)));
  }
  for (const [name, list, build] of LISTS) {
    it(name, () => {
      const matcher = build(list);
      for (const phrase of [...Object.keys(list.match), ...Object.keys(list.marked ?? {})]) {
        const all = choices(phrase);
        // A harmless phrase may take out some of the choices, never most of them.
        const read = all.filter((c) => matcher.test(build === vietnamese ? `${c} ạ` : c));
        assert.ok(read.length > all.length / 2, `${phrase}: ${read.length} of ${all.length} are found, not ${all.filter((c) => !read.includes(c)).slice(0, 5).join(", ")}`);
      }
    });
  }
});
