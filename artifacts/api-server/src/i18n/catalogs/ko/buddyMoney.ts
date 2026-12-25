import type { buddyMoney as en } from "../en/buddyMoney.js";
import type { Translation } from "../../index.js";

export const buddyMoney: Translation<typeof en> = {
  nothingCollected: "결제된 금액이 없어요. 앱 내 결제가 연결되어 있지 않아 모든 수금 합계가 0이에요.",
  someCollected: "앱에서 결제된 예약은 수수료, 환불, 분쟁 금액을 뺀 뒤 회원님에게 반영된 금액을 보여 줘요. 다른 예약과 표시된 수수료는 예상 금액이에요.",
  allEstimates: "모든 금액은 예상 금액이에요.",
  cashNotCharged: "현금 잔금은 기록만 되고 청구되지 않아요.",
  payoutsNotConnected: "지급 시스템이 연결되어 있지 않아요.",
  notPaidOut: "예상 금액(아직 지급되지 않음)",
  credited: "앱에서 결제됨. 수수료, 환불, 분쟁 금액을 뺀 뒤 반영돼요",
  taxNote: "세금 관련 서류는 아직 제공되지 않아요. 세금 신고를 위해 수입 내역을 직접 보관해 주세요. 세금 요약 기능은 이후 버전에서 제공할 계획이에요.",
  service: "서비스 가격",
  tip: "팁 (100% 버디에게 전달, 플랫폼 수수료 없음)",
  tax: "세금",
  total: "지금 결제되는 총액",
  commission: "Portava 수수료 (서비스 가격의 {rate}, 서비스 가격에서 차감되며 총액에 더해지지 않음)",
  buddyReceives: "버디가 받는 금액 (수수료를 뺀 서비스 가격, 팁이 있으면 포함)",
  refundPolicy: "버디가 취소하거나, 서비스를 이용할 수 없거나, 안전 신고가 인정되거나, 서비스 시작 전에 직접 취소하면 전액 환불됩니다. 서비스가 시작된 뒤에는 고객지원에 문의하세요. 환불이 적용되면 수수료도 결제 금액과 함께 환불됩니다.",
  paymentSubmitted: "결제를 요청했어요. 결제 대행사가 확인하면 예약이 결제 완료로 표시돼요.",
  bankConfirms: "앞서 시작한 결제는 그때 사용한 카드의 은행에서 아직 확인해야 해요. 지금 선택한 카드는 사용되지 않아요.",
  refundIssued: "결제 대행사에 환불을 요청했어요. 결제 대행사가 확인하면 확정돼요.",
  refundIssuedBefore: "이 환불은 이미 처리됐어요.",
  refundAskedBefore: "이 환불은 이미 요청됐어요. 결제 대행사가 확인하면 확정돼요.",
  pendingCancelled: "대기 중이던 결제가 취소됐어요. 청구된 금액은 없어요.",
  pendingCancelledOtherStays: "대기 중이던 결제가 취소됐어요. 이 결제는 청구되지 않았어요. 이전에 결제한 금액은 바뀌지 않았어요.",
  stillOpen: "이 예약의 다른 결제 시도가 결제 대행사에 아직 열려 있어 그대로 결제될 수도 있어요. 취소하려면 잠시 후 다시 요청해 주세요.",
  nothingToAsk: "지금은 더 요청할 것이 없어요.",
};
