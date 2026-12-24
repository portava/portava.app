import type { confidence as en } from "../en/confidence.js";
import type { Translation } from "../../index.js";

export const confidence: Translation<typeof en> = {
  verified_live: "تم التحقق مباشرةً",
  community_reported: "من بلاغات المجتمع",
  historical: "بيانات سابقة",
  ai_inference: "استنتاج بالذكاء الاصطناعي",
  cantVerify: "يتعذّر التحقق من الحالة المباشرة الآن — تُعرض آخر المعلومات المعروفة.",
  listingUnmatched: "بيانات من Foursquare جُلبت للتو؛ لم تُطابَق مع مكان في Portava، لذا لم يتم التحقق منها مباشرةً.",
  listingMatched: "مطابق لسجل مباشر في Foursquare (الاسم نفسه وضمن 150 م من هذا المكان).",
  ticketListing: "بيانات من Ticketmaster جُلبت للتو؛ ليست فعالية على Portava، لذا لم يتم التحقق منها مباشرةً.",
  columnCategory: "الفئة",
  columnCity: "المدينة",
  columnRating: "التقييم",
};
