import type { trailStatus as en } from "../en/trailStatus.js";
import type { Translation } from "../../index.js";

export const trailStatus: Translation<typeof en> = {
  active: "نشط",
  freshToday: "جديد اليوم",
  needsUpdates: "يحتاج إلى تحديث",
  seasonal: "موسمي",
  quietNow: "هادئ الآن",
};
