import type { trailStatus as en } from "../en/trailStatus.js";
import type { Translation } from "../../index.js";

export const trailStatus: Translation<typeof en> = {
  active: "活跃",
  freshToday: "今日有更新",
  needsUpdates: "需要更新",
  seasonal: "季节性",
  quietNow: "现在人不多",
};
