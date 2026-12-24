import type { nextStep as en } from "../en/nextStep.js";
import type { Translation } from "../../index.js";

export const nextStep: Translation<typeof en> = {
  overdue: "متأخر: {what}",
  decide: "بحاجة إلى قرار: {question}",
  meetAt: "اللقاء في {place}",
  leaveFor: "الانطلاق إلى {plan}",
  underWay: "{plan} جارٍ الآن",
  headBack: "حان وقت العودة وإخبار الآخرين بوصولك إلى البيت",
};
