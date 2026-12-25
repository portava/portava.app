import type { tripInfo as en } from "../en/tripInfo.js";
import type { Translation } from "../../index.js";

export const tripInfo: Translation<typeof en> = {
  straightLine: "أوقات التنقل حد أدنى بخط مستقيم وليست مسارات مقيسة. قد لا يكون الجدول ممكنًا رغم ظهوره كذلك.",
  allRouted: "أوقات التنقل تقديرية وفق المسار ووقت المغادرة. قد يتعطل الجدول رغم ظهوره ممكنًا.",
  someRouted: "بعض أوقات التنقل تقديرية وفق المسار؛ والبقية حد أدنى بخط مستقيم. قد لا يكون الجدول ممكنًا رغم ظهوره كذلك.",
  emergencyNumbers: "يجب التأكد من أرقام الطوارئ محليًا عند الوصول — فهي تختلف حسب المنطقة وقد تتغير.",
  entryRules: "تتغير قواعد الدخول والتأشيرات دون إشعار. تعرض Portava بيانات مختارة مع تاريخ آخر تحقق — يجب التأكد دائمًا من المصدر الحكومي الرسمي قبل السفر.",
  addLanding: "أضف حجوزات طيران بوقت هبوط لتظهر في لوحة الوصول.",
  reviewDraft: "راجع وأكّد لإنشاء هذه الرحلة.",
  privatePlan: "خطة خاصة",
  planNotLoaded: "تعذّر تحميل الخطة",
  beforeTrip: "قبل الرحلة",
  afterTrip: "بعد الرحلة",
  tripDay: "اليوم {number}",
  madeItTo: "هل تم الوصول إلى {plan}؟",
  madeItToThatPlan: "هل تم تنفيذ تلك الخطة؟",
  fromSuggestion: "من اقتراح: {why}",
  fromIdeas: "أُضيفت من أفكار وقتك الحر.",
};
