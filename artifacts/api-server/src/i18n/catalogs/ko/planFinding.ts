import type { planFinding as en } from "../en/planFinding.js";
import type { Translation } from "../../index.js";

export const planFinding: Translation<typeof en> = {
  planOutsideStage: "이 계획은 속한 구간의 날짜를 벗어나 있어요.",
  planFarFromStage: "이 계획은 속한 구간의 기준 장소에서 {km}km 떨어져 있어요.",
  samePlaceName: { other: "이름이 “{name}”인 계획이 {count}개인데 서로 다른 {places}곳을 가리켜요." },
};
