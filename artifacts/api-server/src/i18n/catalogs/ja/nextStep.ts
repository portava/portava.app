import type { nextStep as en } from "../en/nextStep.js";
import type { Translation } from "../../index.js";

export const nextStep: Translation<typeof en> = {
  overdue: "期限切れ：{what}",
  decide: "決めること：{question}",
  meetAt: "{place}で待ち合わせ",
  leaveFor: "{plan}に向けて出発",
  underWay: "{plan}が進行中です",
  headBack: "戻って、無事に帰ったことを知らせましょう",
};
