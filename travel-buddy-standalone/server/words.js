/**
 * The words of the web pages this server writes, in the languages of the app (src/i18n/locales.ts), and the language of
 * one visitor. Plain data and Node only: the server runs as it is, without the app's TypeScript.
 * The hosted privacy policy is not here: a legal text is not translated by machine.
 */
const WORDS = {
  en: {
    installOnPhone: "Install the Portava app on your phone",
    installTestFlight: "Install Apple's free TestFlight app.",
    testFlightInStore: "TestFlight on the App Store",
    openInvite: "Open your Portava invite.",
    tapInstall: "Tap Install in TestFlight, then open Portava and sign in.",
    needsIos: "Needs iOS 15.1 or later.",
    onComputer: "On a computer?",
    scan: "Scan this with your phone's camera to open this page there.",
    qrAlt: "QR code that opens this page on your phone",
    notExpoGo: "Portava doesn't run in Expo Go. Install the Portava app above instead.",
    privacyPolicy: "Privacy policy",
    openInTestFlight: "Open the Portava invite in TestFlight",
    getOnAppStore: "Get Portava on the App Store",
    installIphoneBuild: "Install the Portava iPhone build",
    iosPending: "The iPhone invite link isn't open yet. If you've been invited, the email from TestFlight has your link.",
    getOnGooglePlay: "Get Portava on Google Play",
    installAndroidBuild: "Install the Portava Android build",
    androidPending: "Portava for Android isn't available to install yet.",
    passportTitle: "{app} Passport",
    passportDescription: "A traveler's passport of trips, stamps & postcards.",
    stampTitle: '"{stamp}" Stamp · {app}',
    stampDescription: '{name} earned the "{stamp}" passport stamp on {app}.',
    stampDescriptionIn: '{name} earned the "{stamp}" passport stamp in {place} on {app}.',
    profileTitle: "{name} · {app} Passport",
    trips: { one: "{count} trip", other: "{count} trips" },
    stamps: { one: "{count} stamp", other: "{count} stamps" },
    onApp: "{stats} on {app}.",
    kicker: "TRAVEL BUDDY · PASSPORT",
    openInApp: "Open in {app}",
    notFound: "Not Found",
    serverError: "Internal Server Error",
  },
  vi: {
    installOnPhone: "Cài ứng dụng Portava trên điện thoại của bạn",
    installTestFlight: "Cài TestFlight, ứng dụng miễn phí của Apple.",
    testFlightInStore: "TestFlight trên App Store",
    openInvite: "Mở lời mời dùng Portava của bạn.",
    tapInstall: "Nhấn Cài đặt trong TestFlight, rồi mở Portava và đăng nhập.",
    needsIos: "Cần iOS 15.1 trở lên.",
    onComputer: "Bạn đang dùng máy tính?",
    scan: "Quét mã này bằng máy ảnh của điện thoại để mở trang này trên điện thoại.",
    qrAlt: "Mã QR mở trang này trên điện thoại của bạn",
    notExpoGo: "Portava không chạy trong Expo Go. Hãy cài ứng dụng Portava ở trên.",
    privacyPolicy: "Chính sách quyền riêng tư",
    openInTestFlight: "Mở lời mời dùng Portava trong TestFlight",
    getOnAppStore: "Tải Portava trên App Store",
    installIphoneBuild: "Cài bản Portava cho iPhone",
    iosPending: "Liên kết mời cho iPhone chưa mở. Nếu bạn đã được mời, liên kết của bạn nằm trong email từ TestFlight.",
    getOnGooglePlay: "Tải Portava trên Google Play",
    installAndroidBuild: "Cài bản Portava cho Android",
    androidPending: "Chưa thể cài Portava cho Android.",
    passportTitle: "Hộ chiếu {app}",
    passportDescription: "Hộ chiếu của một du khách, với các chuyến đi, con dấu và bưu thiếp.",
    stampTitle: "Con dấu “{stamp}” · {app}",
    stampDescription: "{name} đã nhận được con dấu hộ chiếu “{stamp}” trên {app}.",
    stampDescriptionIn: "{name} đã nhận được con dấu hộ chiếu “{stamp}” ở {place} trên {app}.",
    profileTitle: "{name} · Hộ chiếu {app}",
    trips: { other: "{count} chuyến đi" },
    stamps: { other: "{count} con dấu" },
    onApp: "{stats} trên {app}.",
    kicker: "PORTAVA · HỘ CHIẾU",
    openInApp: "Mở trong {app}",
    notFound: "Không tìm thấy trang này",
    serverError: "Đã xảy ra lỗi",
  },
  ar: {
    installOnPhone: "تثبيت تطبيق Portava على هاتفك",
    installTestFlight: "تثبيت تطبيق TestFlight المجاني من Apple.",
    testFlightInStore: "TestFlight على App Store",
    openInvite: "فتح دعوتك إلى Portava.",
    tapInstall: "الضغط على «تثبيت» في TestFlight، ثم فتح Portava وتسجيل الدخول.",
    needsIos: "يتطلب iOS 15.1 أو أحدث.",
    onComputer: "هل تستخدم جهاز كمبيوتر؟",
    scan: "يمكن مسح هذا الرمز بكاميرا الهاتف لفتح هذه الصفحة عليه.",
    qrAlt: "رمز QR يفتح هذه الصفحة على هاتفك",
    notExpoGo: "لا يعمل Portava في Expo Go. يُرجى تثبيت تطبيق Portava من أعلى الصفحة.",
    privacyPolicy: "سياسة الخصوصية",
    openInTestFlight: "فتح دعوة Portava في TestFlight",
    getOnAppStore: "تنزيل Portava من App Store",
    installIphoneBuild: "تثبيت إصدار Portava لأجهزة iPhone",
    iosPending: "رابط الدعوة لأجهزة iPhone غير متاح بعد. إذا وصلتك دعوة، فستجد الرابط في البريد الإلكتروني من TestFlight.",
    getOnGooglePlay: "تنزيل Portava من Google Play",
    installAndroidBuild: "تثبيت إصدار Portava لنظام Android",
    androidPending: "تطبيق Portava لنظام Android غير متاح للتثبيت بعد.",
    passportTitle: "جواز سفر {app}",
    passportDescription: "جواز سفر أحد المسافرين، وفيه رحلات وأختام وبطاقات بريدية.",
    stampTitle: "ختم «{stamp}» · {app}",
    stampDescription: "ختم «{stamp}» في جواز سفر {name} على {app}.",
    stampDescriptionIn: "ختم «{stamp}» من {place} في جواز سفر {name} على {app}.",
    profileTitle: "{name} · جواز سفر {app}",
    trips: { zero: "لا رحلات", one: "رحلة واحدة", two: "رحلتان", few: "{count} رحلات", many: "{count} رحلة", other: "{count} رحلة" },
    stamps: { zero: "لا أختام", one: "ختم واحد", two: "ختمان", few: "{count} أختام", many: "{count} ختمًا", other: "{count} ختم" },
    onApp: "{stats} على {app}.",
    kicker: "PORTAVA · جواز السفر",
    openInApp: "الفتح في {app}",
    notFound: "هذه الصفحة غير موجودة",
    serverError: "حدث خطأ ما",
  },
};
const RTL = new Set(["ar"]);

/** The language a browser asks for first among these; English when it names none. As visitorLocale() in the API server does. */
function visitorLanguage(req) {
  const wanted = String(req.headers["accept-language"] || "").split(",").map((part) => {
    const [tag, ...options] = part.split(";");
    const q = options.map((option) => /^\s*q=([\d.]+)\s*$/.exec(option)?.[1]).find(Boolean);
    return { language: tag.trim().toLowerCase().split(/[-_]/)[0], q: q === undefined ? 1 : Number(q) };
  }).filter(({ language, q }) => Object.hasOwn(WORDS, language) && q > 0);
  return wanted.sort((a, b) => b.q - a.q)[0]?.language ?? "en";
}

/** In Arabic, two invisible marks keep a value, or what a person has written, in its own direction. */
const isolate = (language, value) => (RTL.has(language) ? `\u2068${value}\u2069` : String(value));

/** A text with its values. */
function say(language, key, values = {}) {
  const entry = WORDS[language][key];
  const text = typeof entry === "string" ? entry : entry[new Intl.PluralRules(language).select(values.count)] ?? entry.other;
  return text.replace(/\{(\w+)\}/g, (_, name) =>
    typeof values[name] === "number" ? String(values[name]) : isolate(language, values[name]));
}

module.exports = { WORDS, visitorLanguage, say, isolate, direction: (language) => (RTL.has(language) ? "rtl" : "ltr") };
