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
  ko: {
    installOnPhone: "휴대폰에 Portava 앱 설치하기",
    installTestFlight: "Apple의 무료 앱 TestFlight를 설치하세요.",
    testFlightInStore: "App Store에서 TestFlight 보기",
    openInvite: "Portava 초대를 여세요.",
    tapInstall: "TestFlight에서 ‘설치’를 누른 다음 Portava를 열고 로그인하세요.",
    needsIos: "iOS 15.1 이상이 필요해요.",
    onComputer: "컴퓨터에서 보고 있나요?",
    scan: "휴대폰 카메라로 이 코드를 스캔하면 휴대폰에서 이 페이지가 열려요.",
    qrAlt: "휴대폰에서 이 페이지를 여는 QR 코드",
    notExpoGo: "Portava는 Expo Go에서 실행되지 않아요. 위에서 Portava 앱을 설치해 주세요.",
    privacyPolicy: "개인정보 처리방침",
    openInTestFlight: "TestFlight에서 Portava 초대 열기",
    getOnAppStore: "App Store에서 Portava 받기",
    installIphoneBuild: "iPhone용 Portava 설치하기",
    iosPending: "iPhone용 초대 링크가 아직 열리지 않았어요. 초대를 받았다면 TestFlight에서 보낸 이메일에 링크가 있어요.",
    getOnGooglePlay: "Google Play에서 Portava 받기",
    installAndroidBuild: "Android용 Portava 설치하기",
    androidPending: "Android용 Portava는 아직 설치할 수 없어요.",
    passportTitle: "{app} 여권",
    passportDescription: "여행, 스탬프, 엽서가 담긴 여행자의 여권이에요.",
    stampTitle: "‘{stamp}’ 스탬프 · {app}",
    stampDescription: "{name}님이 {app} 여권의 ‘{stamp}’ 스탬프를 받았어요.",
    stampDescriptionIn: "{name}님이 {place}에서 {app} 여권의 ‘{stamp}’ 스탬프를 받았어요.",
    profileTitle: "{name} · {app} 여권",
    trips: { other: "여행 {count}번" },
    stamps: { other: "스탬프 {count}개" },
    onApp: "{app}에서 {stats}",
    kicker: "PORTAVA · 여권",
    openInApp: "{app}에서 열기",
    notFound: "페이지를 찾을 수 없어요",
    serverError: "문제가 발생했어요",
  },
  zh: {
    installOnPhone: "在手机上安装 Portava 应用",
    installTestFlight: "安装 Apple 的免费应用 TestFlight。",
    testFlightInStore: "在 App Store 查看 TestFlight",
    openInvite: "打开你的 Portava 邀请。",
    tapInstall: "在 TestFlight 中点按“安装”，然后打开 Portava 并登录。",
    needsIos: "需要 iOS 15.1 或更高版本。",
    onComputer: "正在使用电脑？",
    scan: "用手机相机扫描此码，即可在手机上打开这个页面。",
    qrAlt: "在手机上打开这个页面的二维码",
    notExpoGo: "Portava 无法在 Expo Go 中运行。请从上方安装 Portava 应用。",
    privacyPolicy: "隐私政策",
    openInTestFlight: "在 TestFlight 中打开 Portava 邀请",
    getOnAppStore: "在 App Store 下载 Portava",
    installIphoneBuild: "安装 iPhone 版 Portava",
    iosPending: "iPhone 邀请链接尚未开放。如果你已受邀，链接在 TestFlight 发给你的邮件里。",
    getOnGooglePlay: "在 Google Play 下载 Portava",
    installAndroidBuild: "安装 Android 版 Portava",
    androidPending: "Android 版 Portava 暂时还不能安装。",
    passportTitle: "{app} 护照",
    passportDescription: "一位旅行者的护照，收录旅行、印章和明信片。",
    stampTitle: "“{stamp}”印章 · {app}",
    stampDescription: "{name} 在 {app} 上获得了护照印章“{stamp}”。",
    stampDescriptionIn: "{name} 在 {place} 获得了 {app} 护照印章“{stamp}”。",
    profileTitle: "{name} · {app} 护照",
    trips: { other: "{count} 次旅行" },
    stamps: { other: "{count} 枚印章" },
    onApp: "{app} 上的 {stats}。",
    kicker: "PORTAVA · 护照",
    openInApp: "在 {app} 中打开",
    notFound: "找不到这个页面",
    serverError: "出了点问题",
  },
};
const RTL = new Set(["ar"]);

/** The language a browser asks for first among these; English when it names none. As visitorLocale() in the API server does. */
function visitorLanguage(req) {
  const wanted = String(req.headers["accept-language"] || "").split(",").map((part) => {
    const [tag, ...options] = part.split(";");
    const q = options.map((option) => /^\s*q=([\d.]+)\s*$/.exec(option)?.[1]).find(Boolean);
    return { tag: tag.trim().toLowerCase(), q: q === undefined ? 1 : Number(q) };
  }).filter(({ q }) => q > 0);
  wanted.sort((a, b) => b.q - a.q);
  const known = wanted.find(({ tag }, i) => Object.hasOwn(WORDS, languageOf(tag)) && !(tag === "zh" && wanted.slice(0, i).some((one) => languageOf(one.tag) === "zh-hant")));
  return known ? languageOf(known.tag) : "en";
}

/**
 * "vi-vn" is vi. zh is Simplified Chinese here; Traditional Chinese ("zh-Hant", "zh-TW") is written another way and comes in
 * no language of ours, nor does the bare "zh" that a browser puts behind it. As localeOf() in src/i18n/locales.ts.
 */
function languageOf(tag) {
  const [language, ...parts] = tag.split(/[-_]/);
  return language === "zh" && !parts.includes("hans") && parts.some((part) => /^(hant|tw|hk|mo)$/.test(part)) ? "zh-hant" : language;
}

/** For the page itself: Chinese and Japanese share signs that each of them draws in its own way. */
const pageLanguage = (language) => (language === "zh" ? "zh-Hans" : language);

/** In Arabic, two invisible marks keep a value, or what a person has written, in its own direction. */
const isolate = (language, value) => (RTL.has(language) ? `\u2068${value}\u2069` : String(value));

/** A text with its values. */
function say(language, key, values = {}) {
  const entry = WORDS[language][key];
  const text = typeof entry === "string" ? entry : entry[new Intl.PluralRules(language).select(values.count)] ?? entry.other;
  return text.replace(/\{(\w+)\}/g, (_, name) =>
    typeof values[name] === "number" ? String(values[name]) : isolate(language, values[name]));
}

module.exports = { WORDS, visitorLanguage, pageLanguage, say, isolate, direction: (language) => (RTL.has(language) ? "rtl" : "ltr") };
