import type { refundRequest as en } from "../en/refundRequest.js";
import type { Translation } from "../../index.js";

export const refundRequest: Translation<typeof en> = {
  reason: "Lý do: {reason}",
  cancelled: "Lượt đặt đã bị hủy",
  noShow: "Bạn đồng hành không đến",
  notAsAgreed: "Dịch vụ không như đã thỏa thuận",
  wrongCharge: "Số tiền hoặc số lần thanh toán không đúng",
  other: "Lý do khác",
  addedAt: "Bổ sung lúc {at} UTC: {said}",
  addedByPortava: "Do Portava thêm vào: lượt đặt này đã bị hủy và đã có tiền bị thu cho lượt đặt.",
};
