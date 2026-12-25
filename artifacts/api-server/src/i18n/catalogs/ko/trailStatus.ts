import type { trailStatus as en } from "../en/trailStatus.js";
import type { Translation } from "../../index.js";

export const trailStatus: Translation<typeof en> = {
  active: "활성",
  freshToday: "오늘 새로 확인됨",
  needsUpdates: "업데이트 필요",
  seasonal: "계절 한정",
  quietNow: "지금 한산함",
};
