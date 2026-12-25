import type { ServerLocale } from "./locale.js";

const LANGUAGE: Record<Exclude<ServerLocale, "en">, string> = {
  vi: "Vietnamese",
  ar: "Modern Standard Arabic, with Arabic punctuation and the digits 0-9", ko: "Korean, in the polite 해요 style (해요체) throughout", zh: "Simplified Chinese as written in mainland China, with full-width Chinese punctuation, addressing the person as 你",
};

/** The app's own names for its features, so the assistant calls them what the person sees on the screen. */
const FEATURE_NAMES: Record<Exclude<ServerLocale, "en">, string> = {
  vi: "Compass = La bàn, Passport = Hộ chiếu, Stamps = con dấu, Trips = chuyến đi, Circles = Vòng kết nối, Telegraph = Telegraph, Pulse = Nhịp sống, Discovery = Khám phá, Hidden Gems = viên ngọc ẩn, Rent a Buddy = Thuê bạn đồng hành, Safe Return = Về an toàn, Trust Score = điểm tin cậy",
  ar: "Compass = البوصلة, Passport = جواز السفر, Stamps = أختام, Trips = رحلات, Circles = الدوائر, Telegraph = تلغراف, Pulse = النبض, Discovery = استكشاف, Hidden Gems = جواهر خفية, Rent a Buddy = استأجر رفيقًا, Safe Return = العودة الآمنة, Trust Score = درجة الثقة", ko: "Compass = 나침반, Passport = 여권, Stamps = 스탬프, Trips = 여행, Circles = 서클, Telegraph = Telegraph, Pulse = 소식, Discovery = 둘러보기, Hidden Gems = 숨은 명소, Rent a Buddy = 버디 예약, Safe Return = 안전 귀가, Trust Score = 신뢰 점수", zh: "Compass = 指南针, Passport = 护照, Stamps = 印章, Trips = 旅行, Circles = 圈子, Telegraph = Telegraph, Pulse = 动态, Discovery = 发现, Hidden Gems = 隐藏宝地, Rent a Buddy = 预约旅伴, Safe Return = 平安返回, Trust Score = 信任分",
};

/**
 * What to tell a language model so that the person can read its answer. Null for English: an English request
 * stays exactly as it was, because prompts are evaluated and tested word for word.
 */
export function writeInLanguage(locale: ServerLocale): string | null {
  if (locale === "en") return null;
  return `Write every text the person will read in ${LANGUAGE[locale]}. Keep names of places, people, businesses and events, ids, links and currency codes as they are given, and keep every JSON key and every value that must come from a fixed list exactly as specified.`;
}

/** The same for a conversation, where the person's own words count more than the language of their app. */
export function answerInLanguage(locale: ServerLocale): string | null {
  if (locale === "en") return null;
  return `${writeInLanguage(locale)} If the person's latest message is clearly written in another language, answer in that language instead. Names of the app's features: ${FEATURE_NAMES[locale]}. Search words you pass to tools stay in English, except names.`;
}
