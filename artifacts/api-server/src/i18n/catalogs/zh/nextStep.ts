import type { nextStep as en } from "../en/nextStep.js";
import type { Translation } from "../../index.js";

export const nextStep: Translation<typeof en> = {
  overdue: "已逾期：{what}",
  decide: "待决定：{question}",
  meetAt: "在 {place} 见面",
  leaveFor: "出发前往 {plan}",
  underWay: "{plan} 正在进行",
  headBack: "返回，并告诉大家你已到家",
};
