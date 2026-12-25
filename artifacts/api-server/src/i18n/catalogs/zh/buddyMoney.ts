import type { buddyMoney as en } from "../en/buddyMoney.js";
import type { Translation } from "../../index.js";

export const buddyMoney: Translation<typeof en> = {
  nothingCollected: "尚未收取任何款项：应用内收款尚未接入，因此所有收款合计均为 0。",
  someCollected: "对于在应用内付款的预约，显示的是扣除佣金、退款和争议金额后记入你账户的金额。其他预约以及所显示的费用均为估算。",
  allEstimates: "所有数字均为估算。",
  cashNotCharged: "现金尾款只作记录，不会收取。",
  payoutsNotConnected: "收入提现系统尚未接入。",
  notPaidOut: "估算金额，收入尚未发放",
  credited: "应用内付款：已在扣除佣金、退款和争议金额后入账",
  taxNote: "暂不提供税务文件。请自行保留收入记录，以备报税。税务汇总功能计划在未来版本中推出。",
  service: "服务价格",
  tip: "小费（100% 归你的旅伴，平台不收佣金）",
  tax: "税费",
  total: "本次扣款总额",
  commission: "Portava 佣金（服务价格的 {rate}，从服务价格中扣除，不会加到你的总额上）",
  buddyReceives: "你的旅伴实收（扣除佣金后的服务费，加上小费（如有））",
  refundPolicy: "如果旅伴取消、服务无法提供、安全举报经核实成立，或你在服务开始前取消，将全额退款。服务开始后请联系客服。适用退款时，手续费会随付款一并退还。",
  paymentSubmitted: "付款已提交。支付服务商确认后，你的预约会标记为已付款。",
  bankConfirms: "你之前发起的付款仍需银行确认，使用的是当时的银行卡。你现在选择的卡不会被使用。",
  refundIssued: "退款已发起，支付服务商确认后即为最终结果。",
  refundIssuedBefore: "这笔退款之前已经发起。",
  refundAskedBefore: "这笔退款之前已经申请。支付服务商确认后即为最终结果。",
  pendingCancelled: "待处理的付款已取消，未向你收取任何费用。",
  pendingCancelledOtherStays: "待处理的付款已取消，未收取这笔费用。之前已付的款项没有任何变化。",
  stillOpen: "此预约的另一笔付款在支付服务商处仍未结束，仍有可能扣款成功。请稍后再次申请取消。",
  nothingToAsk: "目前无需再申请其他内容。",
};
