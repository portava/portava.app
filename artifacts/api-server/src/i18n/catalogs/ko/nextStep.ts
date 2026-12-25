import type { nextStep as en } from "../en/nextStep.js";
import type { Translation } from "../../index.js";

export const nextStep: Translation<typeof en> = {
  overdue: "기한 지남: {what}",
  decide: "결정하기: {question}",
  meetAt: "{place}에서 만나기",
  leaveFor: "{plan} 장소로 출발하기",
  underWay: "{plan} 진행 중",
  headBack: "돌아가서 집에 도착했다고 알리기",
};
