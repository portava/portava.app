import type { refundRequest as en } from "../en/refundRequest.js";
import type { Translation } from "../../index.js";

export const refundRequest: Translation<typeof en> = {
  reason: "原因：{reason}",
  cancelled: "预约已取消",
  noShow: "旅伴没有来",
  notAsAgreed: "服务与约定不符",
  wrongCharge: "金额或付款次数有误",
  other: "其他原因",
  addedAt: "{at} UTC 补充：{said}",
  addedByPortava: "由 Portava 补充：此预约已取消，但已收取款项。",
};
