import type { refundRequest as en } from "../en/refundRequest.js";
import type { Translation } from "../../index.js";

export const refundRequest: Translation<typeof en> = {
  reason: "السبب: {reason}",
  cancelled: "أُلغي الحجز",
  noShow: "لم يحضر الرفيق",
  notAsAgreed: "لم تكن الخدمة كما اتُّفق عليها",
  wrongCharge: "المبلغ أو عدد الدفعات غير صحيح",
  other: "سبب آخر",
  addedAt: "أُضيف في {at} UTC: {said}",
  addedByPortava: "أضافته Portava: أُلغي هذا الحجز، وكان قد حُصِّل مبلغ مقابله.",
};
