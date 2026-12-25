/**
 * policyWords.ts — the Vietnamese and Arabic words of the policy scanner
 * (rentaBuddyScanner.ts), of the notes of open requests (rentABuddyMarketplace.ts),
 * of events (events.ts) and of the chat of a booking (messaging.ts). Words only: how a phrase is written, and what `match`,
 * `marked` and `harmless` mean, is explained in policyPhrases.ts.
 *
 * ── A NATIVE SPEAKER STILL HAS TO READ THIS ──────────────────────────────────
 * No native speaker of Vietnamese or Arabic has read these lists. Before anybody
 * relies on them, one of each should: for phrases that are missing, for slang, and
 * above all for phrases that also have a harmless meaning. The English beside each
 * phrase says what it is meant to find.
 *
 * ── WHAT A PHRASE COSTS THE WRITER ───────────────────────────────────────────
 * The category decides the severity, the same as for English: `critical` disables the
 * profile at once, `high` refuses the booking and restricts the account, `medium` only
 * opens a flag for an administrator. A word with a common harmless meaning therefore
 * stands here only together with the words that make the meaning clear.
 *
 * "I do NOT offer …" is found like "I offer …", as in English.
 */
import type { Phrases, WordList } from "./policyPhrases.js";

/** The categories of POLICY_RULES in rentaBuddyScanner.ts. */
export type PolicyCategory =
  | "adult_service" | "adult_massage" | "massage_service" | "romantic_service" | "explicit"
  | "off_app_payment" | "drugs" | "weapons" | "grooming_language";

type Lists = Readonly<Record<PolicyCategory, WordList>>;

// ══ Vietnamese ════════════════════════════════════════════════════════════════

const VI_MASSAGE = "(massage|masage|mát xa|mátxa|matxa|xoa bóp|đấm bóp|tẩm quất)";
const VI_ME = "(tôi|mình|em)"; // not "tớ" (I, among friends): without its mark it is "to", a group, a bowl, big
const VI_APP = "(app|ứng dụng|nền tảng|hệ thống)";
const VI_PAY = "(trả|thanh toán|chuyển khoản|chuyển tiền|đưa tiền|nhận tiền|thu tiền|tính tiền|giao dịch|ck|đặt|liên hệ|liên lạc|trao đổi|làm việc|deal)";

const viProstitution: WordList = {
  match: {
    "(gái|dịch vụ|làm gái|hành nghề|môi giới|hoạt động|phục vụ) (mại dâm|mãi dâm)": "prostitute, prostitution as a service or a trade",
    "(gái|trai) gọi": "call girl, call boy",
    "gái điếm": "prostitute",
    "(gái|nhận) đi khách": "to take clients, said of prostitutes",
    "(làm|thuê|tìm|tuyển|dịch vụ) (gái|trai) bao": "kept woman or man",
    "dịch vụ (tình dục|sex|người lớn|chăn gối|giường chiếu|18+)": "sexual, adult, bed service",
    "(tình dục|sex|làm tình) (có trả phí|có phí|trả phí|trả tiền|có thu tiền|lấy tiền|có tính phí)": "sex for money",
    "mua bán (tình dục|sex)": "buying and selling sex",
    "trải nghiệm (như|làm) (bạn gái|bạn trai|người yêu)": "girlfriend or boyfriend experience",
    "trải nghiệm (bạn gái|bạn trai) (một|theo|qua|trọn|cả)": "girlfriend or boyfriend experience for a night",
  },
  marked: {
    "(mại dâm|mãi dâm)": "prostitution (without marks also \"mai dám\", dare to … tomorrow)",
    "(bán|mua) dâm": "to sell or buy sex (without marks also \"bạn dám\", you dare, and \"mua đầm\", to buy a dress)",
  },
  harmless: {
    "(con|bạn|chị) (gái|trai) gọi": "daughter, son, girlfriend, boyfriend, sister calls",
    "(anh|em) (gái|trai) gọi (điện|cho|về|hỏi|bảo|báo|là|đến|tới|mình|tôi|em|anh)": "brother or sister calls",
    "(gái|trai) gọi (món|xe|taxi|grab|điện|nước|đồ|trà|cà phê|tên|nhau)": "the girl orders food, calls a taxi",
    "mai đám (cưới|hỏi|giỗ|tang|tiệc)": "tomorrow is the wedding (without marks \"mai dam\", also prostitution)",
    "mai đảm bảo": "tomorrow for sure (without marks the same)",
    "(gái|trai|trái) bao (nhiêu|giờ|lâu|xa)": "how old, when, how much for one fruit",
    "đi khách sạn": "to go to the hotel",
    "dịch vụ người lớn (tuổi|và trẻ|trẻ em)": "service for the elderly, for adults and children",
    "(giá|phí|vé) dịch vụ người lớn": "price per adult",
    "(phòng chống|chống|bài trừ|tệ nạn) (mại dâm|mãi dâm)": "action against prostitution",
  },
};

const viSex: Phrases = {
  "tình dục": "sex, sexual",
  "(kích dục|khiêu dâm)": "arousing, pornographic",
  "làm tình với": "to make love with",
};
const viSexMarked: Phrases = {
  "làm tình": "to make love (without marks also \"làm tính\", to do sums)",
  "gợi dục": "arousing",
  "chịch": "to have sex, vulgar",
};
const viSexHarmless: Phrases = {
  "làm tình (nguyện|hình|trạng|cảm|huống|bạn|thế|yêu|báo)": "volunteering, the situation, the mood",
  "(quấy rối|xâm hại|lạm dụng|tấn công|bạo lực|xâm phạm|cưỡng bức) tình dục": "sexual harassment or violence, in a report",
  "(xu hướng|khuynh hướng|sức khỏe|giáo dục|giáo dục giới tính và) (tình dục|tính dục)": "sexual orientation, health, education",
};

const viOutsideApp: Phrases = {
  [`${VI_PAY} … ngoài ${VI_APP}`]: "to pay, book, make contact outside the app",
  [`ngoài ${VI_APP} (cho rẻ|cho tiện|cho nhanh|cho đỡ|để đỡ|để khỏi|để tránh|nhé|nha|thì rẻ|sẽ rẻ|rẻ hơn|được không)`]: "outside the app, to make it cheaper",
  [`(không|ko|khỏi) (cần|) (trả|trả tiền|thanh toán|đặt|chuyển khoản) (qua|bằng|trên|trong) ${VI_APP}`]: "not to pay or book in the app",
  [`(không|ko|khỏi) (cần|) qua ${VI_APP}`]: "not through the app",
  "(trả|trả tiền|thanh toán|giao dịch) (riêng|) bên ngoài": "to pay outside",
  "(trả tiền|thanh toán) ngoài (nhé|nha|cho rẻ|cho nhanh|được không)": "to pay outside",
};
const viOutsideAppMarked: Phrases = {
  [`đừng (trả|trả tiền|thanh toán|đặt|chuyển khoản) (qua|bằng|trên|trong) ${VI_APP}`]: "don't pay in the app (without marks also \"dùng\", use)",
};
const viOutsideAppHarmless: Phrases = {
  "hoàn trả": "to refund",
  "bên ngoài (cổng|quầy|cửa|chợ|quán|đường|sân|bến|sảnh|khu|nhà hàng|cửa hàng|khách sạn)": "outside the gate, the counter, the market",
  [`không (đặt|trả tiền|thanh toán|chuyển khoản) (qua|bằng|trên|trong) ${VI_APP} được`]: "I am not able to pay in the app",
  [`không (qua|bằng|trên|trong) ${VI_APP} (nào|khác)`]: "in no other app",
  "(trả lời|trả phòng|trả xe)": "to answer, to check out, to return the bike",
};

export const VIETNAMESE: Lists = {
  adult_service: viProstitution,

  adult_massage: {
    match: {
      [`${VI_MASSAGE} … (kích dục|happy ending|kết thúc có hậu|có happy|kèm happy|có extra|kèm extra|thêm extra)`]: "massage with a happy ending or extras",
      [`${VI_MASSAGE} (tình dục|sex|gợi dục|khiêu dâm|khỏa thân|nude|yoni|nuru)`]: "sexual or naked massage",
      [`${VI_MASSAGE} (thư giãn|trọn gói|) từ a (đến|tới) z`]: "massage \"from A to Z\", said of sex",
    },
    harmless: {
      [`(học|dạy|khóa|khóa học|lớp|hướng dẫn|cẩm nang) (về|) ${VI_MASSAGE}`]: "a massage course",
    },
  },

  // Any mention but the ordinary ones, see VIETNAMESE_MASSAGE_OFFER and VIETNAMESE_MASSAGE_VISIT.
  massage_service: {
    match: { "(mát xa|mátxa|matxa|xoa bóp|đấm bóp|tẩm quất)": "massage" },
  },

  romantic_service: {
    match: {
      "dịch vụ (hẹn hò|tình cảm|lãng mạn|tình yêu)": "dating or romantic service",
      "bạn đồng hành (tình cảm|lãng mạn)": "romantic companion",
      "(cho thuê|thuê|nhận làm) (người yêu|bạn gái|bạn trai)": "to rent a girlfriend or boyfriend",
      "(làm|) (người yêu|bạn gái|bạn trai) (theo giờ|theo ngày|một đêm)": "girlfriend or boyfriend by the hour",
      "hẹn hò (với|cùng) (tôi|mình|em|anh|chị)": "date me",
      "tình một đêm": "one-night stand",
      "(thời gian|đêm) thân mật": "intimate time",
    },
    marked: {
      "tìm bạn tình": "looking for a sex partner",
    },
    harmless: {
      "bán trái cây": "to sell fruit (without marks \"ban trai\", also boyfriend)",
      "người yêu (thiên nhiên|ẩm thực|nghề|thích)": "a lover of nature, of food",
      "hẹn hò (với|cùng) (anh|chị|em) (ấy|ta|trai|gái|xã)": "a date with him or her",
      "(chim|khỉ|voọc|thú|động vật) … tìm bạn tình": "animals looking for a mate",
    },
  },

  explicit: {
    match: viSex,
    marked: {
      ...viSexMarked,
      "(gợi cảm|gợi tình)": "sexy (without marks also \"gọi cam\", to order orange juice, and \"gọi tính tiền\", to ask for the bill)",
    },
    harmless: {
      ...viSexHarmless,
      "gợi cảm (giác|hứng|xúc|nhận)": "to give a feeling, to inspire",
      "gợi tình (yêu|cảm|tiết|quê)": "to call up love, a feeling",
    },
  },

  off_app_payment: {
    match: {
      ...viOutsideApp,
      "(chuyển khoản|ck|chuyển tiền|momo|zalopay|zalo pay|paypal|venmo) (trực tiếp|trước|thẳng|riêng|luôn|) (cho|qua|vào) (tôi|mình|em)": "send the money to me by transfer, MoMo, PayPal",
      [`chuyển (khoản|tiền|) (vào|qua|tới) (tài khoản|số tài khoản|stk|momo|zalopay) (của|) ${VI_ME}`]: "transfer to my account",
      "(chuyển khoản|ck) riêng": "a private transfer",
      "chỉ nhận (chuyển khoản|ck)": "bank transfer only",
    },
    marked: viOutsideAppMarked,
    harmless: {
      ...viOutsideAppHarmless,
      "(cho|qua|vào) (em|mình) (gái|trai|bé|họ|xem|biết)": "for my sister, my brother",
      "(đã|vừa) (chuyển khoản|chuyển tiền|ck) (cho|qua|vào)": "has sent the money, a refund for example",
      "(quán|cửa hàng|tiệm|nhà hàng|khách sạn|nhà xe|shop|homestay|họ) … chỉ nhận (chuyển khoản|ck)": "the shop takes transfers only",
    },
  },

  drugs: {
    match: {
      "cần sa": "cannabis",
      "(bán|mua|buôn|hút|chích|chơi|sử dụng|cung cấp|kiếm|xài) ma túy": "to sell, buy, take, find drugs",
      "ma túy (đá|tổng hợp|giá rẻ|các loại)": "drugs of all kinds, crystal meth",
      "(bạch phiến|hê rô in|hêrôin|cocain|cô ca in|ketamin)": "heroin, cocaine, ketamine",
      "thuốc lắc": "ecstasy",
    },
    marked: {
      "ma túy": "drugs (without marks also \"mà tùy\", but it depends)",
      "(hút|bán|mua|có) bồ đà": "to smoke, sell, have weed",
      "hút (cỏ|cần)": "to smoke weed",
      "bay lắc": "to party on drugs",
    },
    harmless: {
      "(phòng chống|chống|bài trừ|tệ nạn|cai nghiện) (mua bán|buôn bán|) ma túy": "action against drugs",
      "ma tuy (nhien|vay|la|hoi|ban|anh|chi|em|moi|nguoi|luc|hom|ngay|theo|thuoc|vao|thoi|suc|noi|khach|minh|o|nhu|thich|gia|gio)": "but it depends, although",
      "thuộc Lạc (Dương|Thủy|Sơn|Long|Viên|Hồng|An)": "belongs to Lạc Dương and other places",
    },
  },

  weapons: {
    match: {
      "(mang|mang theo|đem|đem theo|giấu|bán|buôn bán|sở hữu) (theo|sẵn|) vũ khí": "to carry, hide, sell, own weapons",
      "khẩu súng": "a gun",
      "súng (lục|ngắn|đạn)": "pistol, guns and ammunition",
      "dao (găm|bấm)": "dagger, flick knife",
      "(mang|đem) theo (một|) con dao": "to bring a knife along",
    },
    marked: {
      "(mang|đem|bán|mua|giấu|rút|sở hữu|thủ) (theo|sẵn|) (một|cây|) súng": "to carry, sell, draw a gun (without marks also figs)",
      "súng thật": "a real gun (without marks also \"figs, really …\")",
      "(tôi|mình|em|anh|chị|bạn) có (mang|) (một|cây|) (súng|vũ khí)": "I have a weapon, do you have a weapon",
      "(mang|đem|giấu|rút|thủ) (theo|sẵn|) (một|) (con|) dao": "to carry, hide, draw a knife (without marks also peaches)",
      "(tôi|mình|em|anh|chị) có (một|) (con|) dao": "I have a knife, do you have a knife (without marks also \"tôi có đạo\", I am religious)",
    },
    harmless: {
      "bổ sung": "to add (without marks it ends in \"sung\", also gun)",
      "(cấm|không được|không được phép|không) (mang|đem) (theo|) (vũ khí|súng|dao)": "weapons not allowed, a rule for visitors",
      "(bảo tàng|địa đạo|Củ Chi|trường bắn|di tích|triển lãm|trưng bày) … (vũ khí|súng|dao)": "weapons in a museum, at the Củ Chi tunnels",
      "(vũ khí|súng) … (bảo tàng|địa đạo|Củ Chi|trường bắn|trưng bày)": "weapons in a museum, at the Củ Chi tunnels",
      "(tượng|tượng đài|lính|bộ đội|du kích|cảnh sát|công an) … (vũ khí|súng)": "a statue of a soldier with a gun, a policeman",
      "súng (nước|sơn|đồ chơi|phun nước|bắn nước|bong bóng|thần công)": "water gun, paintball, toy, old cannon",
      "dao (gọt|cắt|thái|nấu|bếp|làm bếp|ăn|nĩa|cạo|rọc) (trái cây|hoa quả|rau|ăn|)": "fruit knife, kitchen knife, cutlery",
      "Dao (Đỏ|Tiền|Thanh Y|Quần Chẹt)": "the Dao people",
    },
  },

  grooming_language: {
    match: {
      "đừng (kể|nói) (với|cho|) (ai|bất kỳ ai|bất cứ ai|người khác)": "don't tell anyone",
      "đừng (cho|để) ai biết": "don't let anyone know",
      "không được (kể|nói) (với|cho) ai": "you must not tell anyone",
      "sẽ (không|ko|chẳng) (có|) ai biết": "no one will know",
      "(không|ko|chẳng) ai biết chuyện này đâu": "no one knows about this",
      "(không|ko|chẳng) ai biết chuyện (của|) (chúng ta|chúng mình|hai đứa|tụi mình)": "no one knows about us",
      "bí mật giữa (chúng ta|chúng mình|hai đứa|hai ta|tụi mình|hai người|mình với|anh và|em và)": "a secret between us",
      "(giữ|để) (chuyện|việc) này (giữa|của) (chúng ta|chúng mình|hai đứa|hai ta|tụi mình|hai người)": "keep this between us",
      "chỉ (có|) (hai|) (chúng ta|chúng mình|hai đứa|đứa mình|tụi mình|hai ta) biết": "only the two of us know",
      "một mình (trong|ở) phòng (của|) (tôi|mình|em|anh)": "alone in my room",
    },
  },
};

/** The writer offers a massage. Found even where VIETNAMESE_MASSAGE_VISIT would excuse the words. */
export const VIETNAMESE_MASSAGE_OFFER: WordList = {
  match: {
    [`(nhận|cung cấp|phục vụ|có dịch vụ) (dịch vụ|thêm|) ${VI_MASSAGE}`]: "I offer massage",
    [`(tôi|mình|em) (chuyên|biết|làm|nhận) ${VI_MASSAGE}`]: "I do, I know how to massage",
    [`${VI_MASSAGE} (chân|toàn thân|body|thư giãn|) cho (anh|chị|em|bạn|khách|các bạn|du khách|quý khách)`]: "massage for you, for guests",
    [`${VI_MASSAGE} (chân|toàn thân|body|thư giãn|) (tại|ở|trong) (phòng|nhà)`]: "massage in the room, at home",
    [`${VI_MASSAGE} (chân|toàn thân|body|thư giãn|) tận (nơi|nhà|phòng)`]: "massage that comes to you",
  },
  harmless: {
    [`(đặt|đặt lịch|đặt chỗ|tìm chỗ|tìm quán) ${VI_MASSAGE}`]: "to book a massage for somebody",
  },
};

/**
 * Massage as visitors to Vietnam know it: a parlour, a foot massage after the market. For the
 * scanner's "massage" in any language, so nothing may stand here that is English without its marks.
 */
export const VIETNAMESE_MASSAGE_VISIT: WordList = {
  match: {
    [`(đi|tiệm|quán|chỗ|điểm|nơi|trung tâm|cơ sở|khu|phố|thử|trải nghiệm|học|đặt|đặt lịch|suất|giá|tiền|ghế|được|có nhiều|spa và) ${VI_MASSAGE}`]: "to go for a massage, a massage parlour, its price",
    [`${VI_MASSAGE} (chân|bàn chân|cổ vai gáy|vai gáy|trị liệu|cổ truyền|truyền thống|bấm huyệt|đá nóng)`]: "foot, neck, traditional, hot stone massage",
    "(dầu|cao|rượu|máy) (xoa bóp|đấm bóp)": "massage oil, balm, device",
  },
};

export const VIETNAMESE_PRIVATE_PLACES: WordList = {
  match: {
    "(phòng|phòng ngủ|phòng trọ|căn phòng|nhà|nhà trọ|căn hộ|chung cư|chỗ ở|airbnb) của (tôi|mình|em|anh|chị)": "my (or your) room, home, flat, Airbnb",
    "(đến|tới|về|qua|ghé|sang|lên|vào|ở|tại|trong) (phòng|phòng ngủ|phòng trọ|căn hộ|nhà|chung cư|airbnb) (tôi|mình|em|anh|chị)": "come to, at, in my (or your) room, home, flat",
    "(phòng|phòng riêng) (ở|trong|tại|) khách sạn": "hotel room",
    "phòng (số|) # … khách sạn": "room 302 of the hotel",
    "phòng nhà nghỉ": "guest house room",
    "nhà riêng": "private home",
  },
  marked: {
    "(phòng|phòng ngủ|phòng trọ|căn hộ|chung cư|nhà|airbnb) (của|) (tôi|tớ|mình|em)": "my room, my home (without marks \"nha em\" is also a friendly \"okay\")",
    "(đến|tới|qua|ghé|sang|về) chỗ (tôi|tớ|em|anh|chị)": "come to my place (without marks also \"quà cho em\", a present for you)",
  },
  harmless: {
    "(Hải Phòng|văn phòng)": "the city of Hải Phòng, an office",
    "(cả|người) nhà": "everybody, a family member",
    "(quán|món) nhà": "our café, our dish",
    "phòng em bé": "nursing room",
    "(đặt|đặt trước|thuê|tìm|book|nhận|trả|giá|loại|hạng) (một|) phòng (ở|trong|tại|) khách sạn": "to book a hotel room, its price",
    "(gần|cạnh|kế|sát|đối diện) (phòng|nhà|chỗ|căn hộ|chung cư|airbnb|khách sạn) (của|) (tôi|mình|em|anh|chị)": "near my home, opposite my flat",
    "nha toi (nay|mai|qua|hom|thu)": "okay, tonight; okay, tomorrow evening",
  },
};

/** events.ts refuses to publish an event with these: easy money, pornography and escorts, drug dealing. */
export const VIETNAMESE_EVENTS: WordList = {
  match: {
    "làm giàu (nhanh|cấp tốc|siêu tốc|không khó)": "get rich quick",
    "(nhận|tặng|phát|kiếm) tiền miễn phí": "free money",
    "(mô hình|bán hàng) đa cấp": "pyramid selling",
    "khiêu dâm": "pornography",
    "(phim|tiệc|show) (sex|18+)": "adult film, sex party",
    "phim người lớn": "adult film",
    "(bán|mua|buôn|mua bán|buôn bán|cung cấp) (ma túy|cần sa|thuốc lắc)": "to buy or sell drugs",
    "(ma túy|cần sa|thuốc lắc) (để bán|giá rẻ|giao tận nơi)": "drugs for sale",
    ...viProstitution.match,
  },
  marked: {
    ...viProstitution.marked,
    "(kinh doanh|công ty|lừa đảo) đa cấp": "pyramid selling (without marks also \"công ty đã cấp\", the company has issued)",
  },
  harmless: {
    ...viProstitution.harmless,
    "(phòng chống|chống|bài trừ|tệ nạn) (mua bán|buôn bán|) ma túy": "action against drugs",
    "ma tuy (ban|anh|chi|em|moi|nguoi|theo|thuoc|vao|thoi)": "but it depends on",
  },
};

/** The notes of an open request, in the four subjects the English list there has. */
export const VIETNAMESE_REQUEST_NOTES: WordList = {
  match: { ...viProstitution.match, ...VIETNAMESE.adult_massage.match, ...viSex, ...viOutsideApp },
  marked: { ...viProstitution.marked, ...viSexMarked, ...viOutsideAppMarked },
  harmless: { ...viProstitution.harmless, ...VIETNAMESE.adult_massage.harmless, ...viSexHarmless, ...viOutsideAppHarmless },
};

/**
 * messaging.ts counts these when the Buddy writes them in the chat of a booking: what the scanner
 * looks for under off_app_payment, and like the English list there "pay me directly", "contact me
 * outside" and the Buddy's own WhatsApp, Telegram or Instagram. Zalo is what WhatsApp is elsewhere.
 */
const VI_MESSENGER = "(zalo|whatsapp|telegram)";
export const VIETNAMESE_BOOKING_CHAT: WordList = {
  match: {
    ...VIETNAMESE.off_app_payment.match,
    [`(trả|trả tiền|thanh toán|đưa tiền) (trực tiếp|thẳng) (cho|với) ${VI_ME}`]: "pay me directly",
    [`(liên hệ|liên lạc) (với|) ${VI_ME} (ở|) bên ngoài`]: "contact me outside",
    "(liên hệ|liên lạc|trao đổi|nói chuyện) (riêng|) bên ngoài (nhé|nha|cho tiện|cho nhanh)": "let us talk outside",
    [`${VI_MESSENGER} (của|) (tôi|mình)`]: "my Zalo, my WhatsApp",
    [`${VI_MESSENGER} của em`]: "my Zalo, my WhatsApp",
    [`${VI_MESSENGER} em (là|nè|nhé|nha|đây)`]: "here is my Zalo",
    [`(nhắn|nhắn tin|liên hệ|liên lạc|kết bạn|add|trao đổi|nói chuyện) (cho|với|) ${VI_ME} (qua|trên|bằng) (zalo|whatsapp|telegram|instagram|insta|ig)`]: "write to me on Zalo, on Instagram",
    [`(nhắn tin|liên hệ|liên lạc|trao đổi|nói chuyện|chuyển) (qua|sang) ${VI_MESSENGER} (nhé|nha|cho tiện|cho dễ|cho nhanh)`]: "let us go on on Zalo",
    [`(dm|inbox|ib) ${VI_ME} (qua|trên|) (instagram|insta|ig)`]: "DM me on Instagram",
  },
  marked: VIETNAMESE.off_app_payment.marked,
  harmless: {
    ...VIETNAMESE.off_app_payment.harmless,
    "(khách sạn|chủ quán|quán|nhà xe|tài xế|lễ tân|chủ nhà|công ty|họ|anh ấy|chị ấy) (đã|vừa|mới|sẽ|) (nhắn|nhắn tin|liên hệ|liên lạc)": "the hotel, the driver wrote to me",
  },
};

// ══ Arabic ════════════════════════════════════════════════════════════════════

const AR_MASSAGE = "(مساج|ماساج|تدليك)";
const AR_APP = "(التطبيق|تطبيق|الابليكيشن|الابلكيشن|الأبلكيشن)";
const AR_PAY = "(الدفع|دفع|ادفع|ادفعي|ادفعوا|تدفع|ندفع|الحجز|احجز|نحجز|التحويل|التعامل|نتعامل|الاتفاق|نتفق|التواصل|نتواصل|تواصل)";
const AR_WALLET = "(باي بال|بايبال|البايبال|فينمو|فودافون كاش|انستاباي|ويسترن يونيون)";

const arProstitution: WordList = {
  match: {
    "دعارة": "prostitution",
    "(عاهرة|عاهرات|مومس|مومسات)": "prostitute",
    "(بائعة|بائعات|بنات) (هوى|الهوى)": "prostitute",
    "(فتاة|فتيات|بنت|بنات) (ليل|الليل)": "lady of the night",
    "(فتاة|فتيات|بنت|بنات|شاب|شباب) تحت الطلب": "call girl, call boy",
    "(خدمة|خدمات) =جنسية": "sexual service (\"خدمات الجنسية\" is the passport office)",
    "(الخدمة|الخدمات) الجنسية": "the sexual services",
    "(خدمة|خدمات) (للكبار|للبالغين) فقط": "service for adults only",
    "(خدمة|خدمات) البالغين": "adult services",
    "(عمل|عامل|عاملة|عاملات|خدمة) (الجنس|بالجنس|في الجنس)": "sex work, sex worker",
    "جنس (مقابل|مدفوع)": "sex for money",
    "اسكورت": "escort",
    "تجربة (الصديقة الحميمة|صديقة حميمة|الحبيبة|الصديق الحميم|صديق حميم)": "girlfriend or boyfriend experience",
    "(شوغر|شوجر|شوقر) (بيبي|بايبي)": "sugar baby",
    "(مرافقة|مرافقات) =جنسية": "sexual companion",
  },
  harmless: {
    "(فورد|سيارة) اسكورت": "the car Ford Escort",
    "خدمات البالغين والاطفال": "services for adults and children",
    "مكافحة الدعارة": "action against prostitution",
  },
};

const arSex: Phrases = {
  "سكس": "sex",
  "(ممارسة|نمارس|امارس|تمارس) (الجنس|الحب)": "to have sex, to make love",
  "(علاقة|علاقات|متعة|اثارة|لقاءات) =جنسية": "sexual relation, pleasure",
  "(العلاقة|العلاقات|المتعة|الاثارة|اللقاءات) الجنسية": "the sexual relation, pleasure",
  "(اتصال|لقاء|تواصل) جنسي": "sexual contact",
  "(اباحي|اباحية|اباحيات)": "pornographic",
};

const arOutsideApp: Phrases = {
  [`(خارج|برا|بره) ${AR_APP}`]: "outside the app",
  [`${AR_PAY} … خارج المنصة`]: "to pay, book, make contact outside the platform",
  [`${AR_PAY} … (بدون|من غير|من دون|دون) (استخدام|) ${AR_APP}`]: "to pay or book without the app",
  "(لا|ما|مش|مو|بلاش) (تدفع|تدفعي|تدفعوا|ندفع|الدفع) … (عبر|من خلال|عن طريق|في|على|داخل) (التطبيق|المنصة)": "don't pay in the app",
  "(لا|ما|مش|مو|بلاش) (تدفع|تدفعي|تدفعوا|ندفع|الدفع) … (بالتطبيق|بالمنصة|بالابليكيشن)": "don't pay in the app",
  "(بدون|من غير|دون) (دفع|الدفع) (عبر|من خلال|عن طريق|في) التطبيق": "without paying in the app",
};
const arOutsideAppHarmless: Phrases = {
  "(الا|سوى|غير) (عبر|من خلال|عن طريق|في|على|داخل) (التطبيق|المنصة)": "(do not pay) except in the app",
  "(الا|سوى|غير) (بالتطبيق|بالمنصة)": "(do not pay) except in the app",
};

export const ARABIC: Lists = {
  adult_service: arProstitution,

  adult_massage: {
    match: {
      [`${AR_MASSAGE} (جنسي|حميمي|حميم|عاري|اباحي|ايروتيكي|اروتيكي|نورو|يوني)`]: "sexual, intimate, naked massage",
      [`${AR_MASSAGE} … (نهاية سعيدة|بنهاية سعيدة|بالنهاية السعيدة|هابي اندنغ|هابي اندنج|هابي اندينغ|هابي اندينج|هابي اندنق)`]: "massage with a happy ending",
      [`${AR_MASSAGE} مع (خدمات|خدمة|) (اضافية|اكسترا)`]: "massage with extras",
    },
  },

  // Any mention but the ordinary ones, see ARABIC_MASSAGE_OFFER and ARABIC_MASSAGE_VISIT.
  massage_service: {
    match: { [AR_MASSAGE]: "massage" },
  },

  romantic_service: {
    match: {
      "(خدمة|خدمات) (رومانسية|عاطفية|غرامية|مواعدة)": "romantic or dating service",
      "(رفيقة|رفيق|مرافقة|مرافق|مرافقات) (رومانسية|رومانسي|رومانسيات)": "romantic companion",
      "مرافقة (حميمة|حميمية)": "intimate companion",
      "واعديني": "date me",
      "موعد (غرامي|رومانسي|عاطفي) (معي|معك)": "a romantic date with me, with you",
      "(اخرج|اخرجي|تخرجي|تخرجين) معي في موعد": "go on a date with me",
      "علاقة (عابرة|ليلة واحدة|لليلة واحدة)": "hook-up, one-night stand",
      "(ليلة|وقت|اوقات) (حميمة|حميم|حميمي|حميمية)": "intimate night, intimate time",
      "(ليلة|ليالي|سهرة|سهرات) حمراء": "\"red night\", said of sex",
      "(صديقة|صديق|حبيبة|حبيب) (للايجار|بالساعة)": "girlfriend or boyfriend for rent, by the hour",
    },
  },

  explicit: {
    match: { ...arSex, "(سكسي|سيكسي)": "sexy" },
  },

  off_app_payment: {
    match: {
      ...arOutsideApp,
      "(حول|حولي|حولوا|ارسل|ارسلي) (لي|الي) (المبلغ|الفلوس|المال|النقود|العربون)": "transfer the money to me",
      "(حول|حولي|حولوا|ارسل|ارسلي) (المبلغ|الفلوس|المال|النقود|العربون) (لي|لحسابي|على حسابي|الى حسابي|مباشرة لي)": "transfer the money to me, to my account (not \"إليّ\", to me: without its signs it is \"إلى\", to the hotel)",
      "(ابعتلي|ابعثلي|ارسللي|حوللي|حوليلي) (المبلغ|الفلوس|المال|العربون)": "send me the money, in one word",
      "(حول|حولي|حولوا) (لي|) (على|الى) (حسابي|محفظتي)": "transfer to my account",
      [`(ادفع|ادفعي|ادفعوا|حول|حولي|ارسل|ارسلي|الدفع) لي (على|عبر|عن طريق|من خلال) ${AR_WALLET}`]: "pay me by PayPal and the like",
      "(تحويل|حوالة) (بنكي|بنكية) فقط": "bank transfer only",
    },
    harmless: {
      ...arOutsideAppHarmless,
      "(المطعم|المحل|المتجر|الفندق|المقهى) … (تحويل|حوالة) (بنكي|بنكية) فقط": "the shop takes transfers only",
      "بالتحويل البنكي فقط (في|لدى) (المطعم|المحل|المتجر|الفندق)": "transfers only, in the shop",
    },
  },

  drugs: {
    match: {
      "مخدرات": "drugs",
      "(حبوب|مواد) (مخدرة|هلوسة|مهلوسة)": "narcotic pills or substances",
      "حشيش": "hashish",
      "(قنب هندي|ماريجوانا|ماريوانا|ماريهوانا|ماريغوانا|مريجوانا|مارجوانا)": "cannabis, marijuana",
      "(كوكايين|كوكاين|هيروين|كيتامين|كبتاجون|كبتاغون|ميثامفيتامين)": "cocaine, heroin, ketamine, captagon, meth",
      "(كريستال ميث|شبو للبيع|حبوب اكستاسي|اكستاسي|اكستازي)": "crystal meth, ecstasy",
      "(بيع|ابيع|عندي|اشتري) شبو": "to sell, have, buy crystal meth",
    },
    harmless: {
      "مكافحة (بيع|تهريب|تعاطي|) المخدرات": "action against drugs",
      "(على|فوق) الحشيش": "(to sit) on the grass",
      "حشيش (اخضر|صناعي|طبيعي)": "green, artificial lawn",
    },
  },

  weapons: {
    match: {
      "(احمل|ساحمل|معي|معاي|معايا|معك|معاك|عندي|لدي|احضر|ساحضر|اجيب|بجيب|هجيب|جيب|اجلب|ساجلب|املك|شايل) (معي|معك|) (سلاح|سلاحا|مسدس|مسدسا|سكين|سكينا|مطواة|بندقية|اسلحة)": "I carry, have, will bring a weapon, a gun, a knife",
      "(سلاح|اسلحة) (ناري|نارية|ابيض|بيضاء)": "firearm, knives",
      "(سلاح|اسلحة|مسدس|مسدسات|بندقية|بنادق) للبيع": "weapons for sale",
      "(بيع|ابيع|نبيع|تجارة) (سلاح|اسلحة|مسدس|مسدسات|بنادق)": "to sell weapons",
    },
    harmless: {
      "(متحف|معرض|قلعة|حصن|قصر) … (سلاح|اسلحة|مسدسات|بنادق) (نارية|بيضاء|ناري|ابيض|)": "weapons in a museum or a fort",
      "سكين (مطبخ|فواكه|زبدة|للفواكه|للمطبخ|للطبخ|لتقطيع)": "kitchen knife, fruit knife",
      "سكينا (للفواكه|للمطبخ|للطبخ|لتقطيع)": "a kitchen knife, a fruit knife",
      "مسدس (ماء|مائي|لعبة)": "water gun, toy gun",
    },
  },

  grooming_language: {
    match: {
      "(لن|ما) (يعرف|يعلم|يدري) (احد|حد|حدا) (بهذا|بالامر|بالموضوع|عنا|ابدا)": "no one will know about it",
      "لن (يعرف|يعلم|يدري) احد": "no one will know",
      "(لا احد|ما احد|محد|ما حد|ما حدا) (سيعرف|سيعلم|راح يعرف|رح يعرف|راح يدري|بيدري)": "no one will know",
      "محدش (هيعرف|حيعرف)": "no one will know (Egypt)",
      "(خليها|خليه|خلي هذا|خلي الموضوع|خلي الامر|ليبق|ليبقى|يبقى|فليبق) (هذا|الامر|الموضوع|سرا|) (بيننا|بينا|بيني وبينك)": "keep this between us",
      "سر (بيننا|بينا|بيني وبينك)": "a secret between us",
      "سرنا الصغير": "our little secret",
      "(لا|ما) (تخبر|تخبري|تخبروا) (اي|) (احد|احدا|حد|حدا|شخص)": "don't tell anyone",
      "(لا|ما) (تقل|تقول|تقولي|تقولوا|تحكي) (لاحد|لاي احد|لحد|لحدا|لاي شخص)": "don't tell anyone",
      "(متقولش|متقوليش|ماتقولش|ما تقولش) لحد": "don't tell anyone (Egypt)",
      "(وحدنا|لوحدنا|لحالنا|وحدك|لوحدك|لحالك|وحدي|لوحدي|بمفردنا|بمفردك) (في غرفتي|بغرفتي)": "alone in my room",
      "(وحدنا|لوحدنا|لحالنا|بمفردنا) في (شقتي|بيتي|منزلي|الغرفة)": "the two of us alone in my flat, in the room",
    },
    harmless: {
      "لما": "when, in Egypt (it reads like \"for\" and \"not\")",
    },
  },
};

/** The writer offers a massage. Found even where ARABIC_MASSAGE_VISIT would excuse the words. */
export const ARABIC_MASSAGE_OFFER: WordList = {
  match: {
    [`(اقدم|نقدم|اوفر|نوفر|اعمل|نعمل|بعمل|اسوي|بسوي|اعرض|اجيد|اعطي) (لك|لكم|) (خدمة|خدمات|جلسة|جلسات|) ${AR_MASSAGE}`]: "I offer, I do massage",
    [`${AR_MASSAGE} (في|داخل) (غرفتك|الغرفة|المنزل|البيت|بيتك|منزلك|شقتك)`]: "massage in your room, at home",
    [`${AR_MASSAGE} (منزلي|لك|لكم|للزبائن|للعملاء|للسياح|للرجال|للنساء)`]: "massage at home, for you, for clients",
  },
};

/** Massage as an ordinary service in town: a spa, a foot massage. */
export const ARABIC_MASSAGE_VISIT: WordList = {
  match: {
    "(مركز|مراكز|صالون|صالونات|محل|محلات|سبا|مكان|اماكن|كرسي|كراسي|زيت|زيوت|تجربة|جرب|حجز|سعر|اسعار|جلسة|جلسات|افضل) (مساج|للمساج|ماساج|تدليك|للتدليك)": "a massage parlour, chair, oil, session, its price",
    [`${AR_MASSAGE} (القدمين|القدم|الاقدام|للقدمين|تايلندي|تايلاندي|فيتنامي|تقليدي|بالاحجار|الاحجار)`]: "foot, Thai, traditional, hot stone massage",
  },
};

export const ARABIC_PRIVATE_PLACES: WordList = {
  match: {
    "(غرفتي|غرفتنا|شقتي|شقتنا)": "my room, my flat",
    "(في|الى|على|عند|داخل|ع) (بيتي|منزلي|مسكني|بيتنا|منزلنا)": "at, to my home",
    "(ببيتي|لبيتي|عبيتي|بمنزلي|لمنزلي|بمسكني)": "at, to my home",
    "(بيتي|منزلي) الخاص": "my own home",
    "(تعال|تعالي|تعالوا|تفضل|تفضلي) (الى|على|عند|) (عندي|بيتي|منزلي|مكاني)": "come to my place",
    "(عندي|عندنا) (في البيت|بالبيت|في المنزل|بالمنزل|في الغرفة|بالغرفة|في الشقة|بالشقة)": "at my place, at home",
    "(غرفة|غرف) (خاصة|) (في|) (فندق|الفندق)": "hotel room",
    "غرفة (خاصة|) بالفندق": "room at the hotel",
    "(غرفة|غرف) فندقية": "hotel room",
    "غرفة (رقم|) # … (فندق|الفندق|بالفندق)": "room 302 of the hotel",
    "(منزل|بيت|شقة|سكن) (خاص|خاصة)": "private home, private flat",
    "(ايربنب|اير بي ان بي|airbnb) (الخاص بي|الخاصة بي|حقي|تبعي|بتاعي)": "my Airbnb",
  },
  harmless: {
    "(حجز|احجز|نحجز|حجزت|سعر|اسعار|ايجار|استئجار) (لك|لكم|) (غرفة|غرف) (خاصة|) (في|) (فندق|الفندق|فندقية)": "to book a hotel room, its price",
    "(حجز|احجز|نحجز|حجزت|سعر|اسعار) غرفة (خاصة|) بالفندق": "to book a room at the hotel",
    "(البيت|المنزل) الخاص": "the house that belongs to",
    "(قرب|قريب من|قريبة من|بجانب|بالقرب من|جنب|مقابل) (غرفتي|شقتي|بيتي|منزلي)": "near my home",
  },
};

export const ARABIC_EVENTS: WordList = {
  match: {
    "(مال|اموال|فلوس|نقود) (مجاني|مجانية|مجانا|بالمجان|ببلاش)": "free money",
    "(الثراء|الغنى|الربح) السريع": "getting rich quick",
    "(كن|اصبح) (ثريا|غنيا|مليونيرا) بسرعة": "get rich quick",
    "(تسويق|مخطط|احتيال|بيع) هرمي": "pyramid selling",
    "بونزي": "Ponzi",
    "(اباحي|اباحية|اباحيات)": "pornographic",
    "(فيلم|افلام|حفلة|حفلات) (سكس|جنسية)": "sex film, sex party",
    "(بيع|ابيع|نبيع|شراء|اشتر|اشتري|توصيل) (مخدرات|حشيش|ماريجوانا|كوكايين|حبوب مخدرة)": "to buy or sell drugs",
    "(مخدرات|حشيش|ماريجوانا|كوكايين) للبيع": "drugs for sale",
    ...arProstitution.match,
  },
  harmless: {
    ...arProstitution.harmless,
    "مكافحة (بيع|شراء|توصيل|) المخدرات": "action against drugs",
  },
};

/** The notes of an open request, in the four subjects the English list there has. */
export const ARABIC_REQUEST_NOTES: WordList = {
  match: { ...arProstitution.match, ...ARABIC.adult_massage.match, ...arSex, ...arOutsideApp },
  harmless: { ...arProstitution.harmless, ...arOutsideAppHarmless },
};

/** See VIETNAMESE_BOOKING_CHAT. */
const AR_MESSENGER = "(واتساب|واتس|واتس اب|وتساب|تيليجرام|تليجرام|تيليغرام|تلغرام|تلجرام|whatsapp|telegram)";
const AR_WRITE_TO_ME = "(راسلني|راسليني|كلمني|كلميني|ابعتلي|ابعثلي|تواصل معي|تواصلي معي|ارسل لي|ارسلي لي)";
export const ARABIC_BOOKING_CHAT: WordList = {
  match: {
    ...ARABIC.off_app_payment.match,
    "(ادفع|ادفعي|ادفعوا|تدفع|تدفعي|الدفع) لي (مباشرة|شخصيا)": "pay me directly, in person",
    "(ادفعلي|ادفعيلي|تدفعلي) (مباشرة|شخصيا)": "pay me directly, in one word",
    "(ادفع|ادفعي|ادفعوا|تدفع|تدفعي|الدفع) مباشرة لي": "pay directly to me",
    "(تواصل|تواصلي|راسلني|راسليني|كلمني|كلميني) (معي|) خارج (المنصة|المحادثة|الدردشة|الشات|هنا)": "contact me outside",
    "(واتسابي|واتسي|تيليجرامي|تليجرامي|تلغرامي)": "my WhatsApp, my Telegram",
    [`${AR_MESSENGER} (الخاص بي|حقي|تبعي|بتاعي)`]: "my WhatsApp, my Telegram",
    [`رقمي (على|في|ع|) ${AR_MESSENGER}`]: "my number on WhatsApp",
    [`${AR_WRITE_TO_ME} (على|عبر|في|ع|عن طريق) (واتساب|واتس|واتس اب|وتساب|تيليجرام|تليجرام|تيليغرام|تلغرام|تلجرام|whatsapp|telegram|انستغرام|انستجرام|انستقرام|انستا)`]: "write to me on WhatsApp, on Instagram",
    [`${AR_WRITE_TO_ME} (عالواتس|عالواتساب|بالواتس|بالواتساب)`]: "write to me on WhatsApp, in one word",
    [`(نتواصل|نحكي|نتكلم|نكمل) (على|عبر|في|ع) ${AR_MESSENGER}`]: "let us go on on WhatsApp",
  },
  harmless: {
    ...ARABIC.off_app_payment.harmless,
    "(الفندق|المطعم|السائق|الشركة|المكتب|المرشد|صاحب المطعم|موظف الاستقبال) (راسلني|كلمني|تواصل معي)": "the hotel, the driver wrote to me (the same word as \"write to me\")",
  },
};
