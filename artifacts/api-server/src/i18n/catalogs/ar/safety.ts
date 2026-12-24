import type { safety as en } from "../en/safety.js";
import type { Translation } from "../../index.js";

export const safety: Translation<typeof en> = {
  anUnknownArea: "منطقة غير معروفة",
  aScheduledTime: "الموعد المحدد",

  reminderTitle: "تسجيل الوصول للعودة الآمنة",
  reminderBody: "هل عدت بخير؟ اضغط لتأكيد أنك بأمان.",
  missedTitle: "فات موعد تسجيل العودة الآمنة",
  missedBody: "انتهى الوقت المحدد. اضغط لتأكيد أنك بخير أو لطلب المساعدة.",
  checkInPromptTitle: "🛡️ تسجيل الوصول للعودة الآمنة",
  checkInPromptBody: "يُرجى تسجيل الوصول قبل إرسال التنبيه",
  checkInPromptBodyLeft: "يُرجى تسجيل الوصول — الوقت المتبقي قبل إرسال التنبيه: {time}",

  alertTitle: "فات موعد تسجيل وصول {name}",
  alertBody: "آخر مكان معروف: {area}. موعد العودة المتوقع: {time}",
  alertBodyPlace: "آخر مكان معروف: بالقرب من {place} في {area}. موعد العودة المتوقع: {time}",
  alertBodyPlanUnchecked: "آخر مكان معروف: {area} (كانت هناك خطة، لكن تعذّر التحقق من مكانها). موعد العودة المتوقع: {time}",
  clearedTitle: "{name} بأمان",
  clearedBody: "أكّد {name} أن كل شيء بخير",
  clearedBodyNobody: "تم التأكيد أن كل شيء بخير",

  liveShareTitle: "شارك {actor} موقعه",
  liveShareBody: "مشاركة الموقع المباشر مفعّلة. لا تظهر الإحداثيات الدقيقة.",
  liveShareHidden: "الموقع المباشر مفعّل — افتح التطبيق لعرضه.",
  contactAddedTitle: "شارك {actor} موقعه معك",
  contactAddedBody: "أضافك {actor} كجهة اتصال للعودة الآمنة",
  locationRemoved: "[الموقع]",
  coordinatesRemoved: "[تم إخفاء الموقع]",
  addressRemoved: "[تم إخفاء العنوان]",

  alarmTitle: "تنبيه سلامة",
  alarmBody: "أطلق {actor} تنبيه سلامة",
  alarmBody_need_help: "يطلب {actor} المساعدة",
  alarmBody_heads_up: "أرسل {actor} تنبيهًا بشأن السلامة",
  alarmBody_all_clear: "أعلن {actor} أن الوضع آمن",
  allClearTitle: "الوضع آمن",
  allClearBody: "أعلن {actor} أن الوضع آمن",

  needHelpTitle: "تنبيه سلامة في الدائرة",
  needHelpBody: "قد يحتاج {actor} إلى المساعدة. اضغط للاطمئنان.",
  needHelpBodyIn: "قد يحتاج {actor} إلى المساعدة أثناء {context}. اضغط للاطمئنان.",

  buddyAlertTitle: "تنبيه سلامة",
  buddyAlertBody: "هناك تنبيه سلامة مفتوح يخص خدمة الرفيق.",
  buddyAlertBodyUnchecked: "وصل تنبيه طارئ. لم نتمكن بعد من التحقق من الشخص المعني. افتح القائمة.",

  returnTitle_explore: "لديك وقت أطول في الترانزيت",
  returnTitle_start_heading_back: "حان وقت بدء العودة إلى المطار",
  returnTitle_leave_now: "يجب العودة إلى المطار الآن",
  returnTitle_get_help: "رحلتك التالية معرّضة للفوات",
  returnBody_explore: "لديك متسع من الوقت للاستكشاف.",
  returnBody_start_heading_back: "حان وقت الاستعداد والتخطيط لطريق العودة.",
  returnBody_leave_now: "يجب التوجه إلى المطار الآن.",
  returnBody_get_help: "رحلتك التالية معرّضة للفوات — يجب التوجه إلى المطار وطلب المساعدة.",
  bookedTravelerTitle: "المسافر الذي حجز معك",
  bookedTravelerBody: "المسافر الذي حجز معك في طريق العودة إلى المطار.",
};
