import type { refundRequest as en } from "../en/refundRequest.js";
import type { Translation } from "../../index.js";

export const refundRequest: Translation<typeof en> = {
  reason: "理由：{reason}",
  cancelled: "予約がキャンセルされた",
  noShow: "バディが来なかった",
  notAsAgreed: "サービスが合意した内容と違った",
  wrongCharge: "金額または支払い回数が間違っている",
  other: "その他",
  addedAt: "{at}（UTC）に追記：{said}",
  addedByPortava: "Portavaによる追記：この予約はキャンセルされましたが、代金が支払われています。",
};
