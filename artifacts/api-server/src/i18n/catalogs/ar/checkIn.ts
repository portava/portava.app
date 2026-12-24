import type { checkIn as en } from "../en/checkIn.js";
import type { Translation } from "../../index.js";

export const checkIn: Translation<typeof en> = {
  waitlisted: "اكتمل عدد المشاركين في الفعالية — تمت إضافتك إلى قائمة الانتظار",
  alreadyWaitlisted: "أنت في قائمة الانتظار بالفعل",
  reported: "تم إرسال البلاغ",
  closedEvent: "فعالية غير متاحة لك",
  revealAfterAcceptance: "يظهر مكان اللقاء الدقيق بعد القبول",
  revealByHost: "ستتم مشاركة الموقع الدقيق عندما يكشف عنه المضيف",
  exactShared: "تمت مشاركة الموقع الدقيق",
  checkedInLate: "تم تسجيل وصولك (سُجِّل على أنه وصول متأخر).",
  checkedIn: "تم تسجيل وصولك! 🎉",
  noGeofence: "لم يُحدَّد نطاق لتسجيل الوصول",
  not_checked_in: "لم يُسجَّل الوصول",
  on_the_way: "في الطريق",
  nearby: "في الجوار",
  arrived: "تم الوصول",
  late: "تم الوصول (متأخرًا)",
  no_show: "غياب",
  left: "تمت المغادرة",
  unknown: "غير معروف",
  notShared: "لم تتم المشاركة بعد",
  seenLongAgo: "آخر ظهور منذ فترة",
  justNow: "الآن",
  minutesAgo: { zero: "الآن", one: "قبل دقيقة", two: "قبل دقيقتين", few: "قبل {count} دقائق", many: "قبل {count} دقيقة", other: "قبل {count} دقيقة" },
  hoursAgo: { zero: "قبل أقل من ساعة", one: "قبل ساعة", two: "قبل ساعتين", few: "قبل {count} ساعات", many: "قبل {count} ساعة", other: "قبل {count} ساعة" },
  overADayAgo: "قبل أكثر من يوم",
};
