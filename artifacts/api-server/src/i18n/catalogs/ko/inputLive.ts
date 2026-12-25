import type { inputLive as en } from "../en/inputLive.js";
import type { Translation } from "../../index.js";

export const inputLive: Translation<typeof en> = {
  pickingUp: "붐비기 시작함",
  gettingBusier: "점점 붐비는 중",
  atBusiest: "가장 붐비는 시간",
  steady: "변화 없음",
  windingDown: "한산해지는 중",
  thinningOut: "사람이 줄어드는 중",
  movingOn: "다른 곳으로 이동하는 중",
  veryQuiet: "지금 아주 한산함",
  quiet: "지금 한산함",
  moderate: "적당히 붐빔",
  busy: "지금 붐빔",
  packed: "지금 꽉 참",
  confirmed: "최근 확인됨",
  justNow: "방금 업데이트됨",
  minutesAgo: "{minutes} 전 업데이트됨",
  hoursAgo: "{hours} 전 업데이트됨",
  daysAgo: "{days} 전 업데이트됨",
};
