import type { trailStatus as en } from "../en/trailStatus.js";
import type { Translation } from "../../index.js";

export const trailStatus: Translation<typeof en> = {
  active: "活動中",
  freshToday: "今日更新",
  needsUpdates: "更新が必要",
  seasonal: "季節限定",
  quietNow: "今は空いています",
};
