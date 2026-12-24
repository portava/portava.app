import type { trailStatus as en } from "../en/trailStatus.js";
import type { Translation } from "../../index.js";

export const trailStatus: Translation<typeof en> = {
  active: "Đang hoạt động",
  freshToday: "Mới hôm nay",
  needsUpdates: "Cần cập nhật",
  seasonal: "Theo mùa",
  quietNow: "Hiện đang vắng",
};
