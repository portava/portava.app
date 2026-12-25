import type { refundRequest as en } from "../en/refundRequest.js";
import type { Translation } from "../../index.js";

export const refundRequest: Translation<typeof en> = {
  reason: "사유: {reason}",
  cancelled: "예약이 취소됐어요",
  noShow: "버디가 오지 않았어요",
  notAsAgreed: "서비스가 합의한 내용과 달랐어요",
  wrongCharge: "금액 또는 결제 횟수가 잘못됐어요",
  other: "기타",
  addedAt: "{at} UTC에 추가됨: {said}",
  addedByPortava: "Portava가 추가함: 이 예약은 취소됐는데 요금이 결제됐어요.",
};
