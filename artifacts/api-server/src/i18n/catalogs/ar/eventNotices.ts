import type { eventNotices as en } from "../en/eventNotices.js";
import type { Translation } from "../../index.js";

export const eventNotices: Translation<typeof en> = {
  anEventFirst: "إحدى الفعاليات",
  theEvent: "الفعالية",
  yourEvent: "فعاليتك",
  eventFirst: "الفعالية",

  updatedTitle: "تم تحديث الفعالية",
  updatedBody: "تم تحديث «{event}» — يُرجى الاطلاع على التفاصيل.",
  cancelledTitle: "تم إلغاء الفعالية",
  cancelledBody: "تم إلغاء «{event}».",
  cancelledBodyByHost: "ألغى المضيف «{event}».",
  postponedTitle: "تم تأجيل الفعالية",
  postponedBody: "تم تأجيل «{event}». ستصلك المستجدات قريبًا.",
  announcementTitle: "تحديث: {event}",
  reviewTitle: "كيف كانت الفعالية؟",
  reviewBody: "شاركنا تقييمك لـ«{event}» — رأيك يفيد المجتمع.",
  reviewBodyShort: "شاركنا تقييمك لـ«{event}»",

  joinRequestTitle: "طلب انضمام جديد",
  joinRequestBody: "يريد أحدهم الانضمام إلى «{event}»",
  joinApprovedTitle: "تم قبولك! 🎉",
  joinApprovedBody: "تم قبول طلبك للانضمام إلى «{event}».",
  joinDeclinedTitle: "تم رفض طلب الانضمام",
  joinDeclinedBody: "تم رفض طلبك للانضمام إلى «{event}».",
  inviteTitle: "لديك دعوة!",
  inviteBody: "وصلتك دعوة إلى فعالية.",

  spotOpenedTitle: "توفّر مكان!",
  spotOpenedBody: "حان دورك في قائمة الانتظار. افتح الفعالية للاطلاع على الموعد النهائي والقبول.",
  spotWithdrawnTitle: "المكان لم يعد متاحًا",
  spotWithdrawnBody: "قلّل المضيف عدد الأماكن. ما زال مكانك محفوظًا في قائمة الانتظار.",
  spotWithdrawnBodyLong: "قلّل المضيف عدد الأماكن، لذلك أُلغي المكان المعروض عليك. ما زال مكانك محفوظًا في قائمة الانتظار.",
  historyConsent: "استخدام فئات الفعاليات العامة السابقة التي تأكد حضوري لها لتخصيص اقتراحات الفعاليات في هذا القسم حتى تاريخ الانتهاء المحدد. يمكنني سحب هذا الإذن في أي وقت.",
};
