import type { trailStatus as en } from "../en/trailStatus.js";
import type { Translation } from "../../index.js";

export const trailStatus: Translation<typeof en> = {
  active: "มีความเคลื่อนไหว",
  freshToday: "มีของใหม่วันนี้",
  needsUpdates: "ต้องอัปเดต",
  seasonal: "ตามฤดูกาล",
  quietNow: "ตอนนี้เงียบ",
};
