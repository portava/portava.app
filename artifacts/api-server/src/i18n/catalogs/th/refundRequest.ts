import type { refundRequest as en } from "../en/refundRequest.js";
import type { Translation } from "../../index.js";

export const refundRequest: Translation<typeof en> = {
  reason: "เหตุผล: {reason}",
  cancelled: "การจองถูกยกเลิก",
  noShow: "บัดดี้ไม่มา",
  notAsAgreed: "บริการไม่เป็นไปตามที่ตกลงกัน",
  wrongCharge: "จำนวนเงินหรือจำนวนครั้งที่ชำระไม่ถูกต้อง",
  other: "เรื่องอื่น",
  addedAt: "เพิ่มเมื่อ {at} UTC: {said}",
  addedByPortava: "เพิ่มโดย Portava: การจองนี้ถูกยกเลิก และมีการเก็บเงินไปแล้ว",
};
