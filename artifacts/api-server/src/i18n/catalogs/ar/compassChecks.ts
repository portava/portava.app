import type { compassChecks as en } from "../en/compassChecks.js";
import type { Translation } from "../../index.js";

export const compassChecks: Translation<typeof en> = {
  unknownHours: "لم أتمكن من التحقق من وقت الفتح أو الإغلاق.",
  unknownPrice: "لم أتمكن من التحقق من سعر الدخول.",
  freeAdmission: "{name} مُدرج بدخول مجاني.",
  note: "ملاحظة حول الدقة:",
  live_claim_without_verified_source: "لم يُتحقق من أي مصدر مباشر هذه المرة، لذا فما ذُكر أعلاه عن الوضع الآن هو آخر ما هو معروف وليس مما تم التحقق منه للتو.",
  wait_time_without_source: "لا توجد هذه المرة أي قراءة لوقت الانتظار، لذا فأي رقم انتظار أعلاه ليس قياسًا فعليًا.",
  crowd_claim_without_observation: "لا توجد هذه المرة أي قراءة للازدحام، لذا فأي وصف أعلاه لمدى الازدحام ليس قياسًا فعليًا.",
  travel_duration_without_route: "لم يُحسب هذه المرة أي مسار أو وقت تنقّل، لذا فأي مدة تنقّل أعلاه تقديرية وليست مقيسة.",
  truth_class_not_qualified: "المعلومات عن مكان واحد على الأقل أعلاه ليست ملاحظة مباشرة (بل توقّع أو استنتاج أو بلاغات متضاربة أو بيانات قديمة أو دون دليل حالي)، لذا يجب فهم أي حالة مذكورة أعلاه على هذا الأساس.",
};
