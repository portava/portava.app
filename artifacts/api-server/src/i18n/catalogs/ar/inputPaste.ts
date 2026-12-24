import type { inputPaste as en } from "../en/inputPaste.js";
import type { Translation } from "../../index.js";

export const inputPaste: Translation<typeof en> = {
  coordinates: "إحداثيات ملصقة",
  mapLink: "رابط خريطة",
  line: "سطر ملصق",
  eventLink: "رابط فعالية",
  shortMapLink: "رابط خريطة مختصر",
  link: "رابط",
  flight: "تفاصيل رحلة جوية",
  hotel: "حجز فندق",
  event: "فعالية: {title}",
  shortLinkUnread: "لا يمكن قراءة روابط الخرائط المختصرة. يُرجى فتح الرابط ونسخ العنوان الكامل من المتصفح.",
  otherLinkUnread: "هذا الرابط ليس من خريطة يمكننا قراءتها (Google Maps أو Apple Maps أو OpenStreetMap).",
  flightNotPlace: "لا يمكن إضافة تفاصيل رحلة جوية كمكان. يُرجى إضافة مدينة الوصول بدلًا من ذلك.",
  bookingWithoutPlace: "تعذّر العثور على اسم مكان الإقامة أو عنوانه في هذا الحجز.",
  noAnswer: "تعذّر التحقق من هذا العنصر — لم تستجب خدمة البحث عن الأماكن.",
  lookupFailed: "تعذّر التحقق من هذا العنصر — فشل البحث عن المكان.",
  pointUnnamed: "تعذّرت تسمية هذه النقطة — لم تستجب خدمة البحث عن الأماكن.",
  unchecked: "تعذّر التحقق من هذا العنصر.",
  eventUnchecked: "تعذّر التحقق من رابط هذه الفعالية.",
};
