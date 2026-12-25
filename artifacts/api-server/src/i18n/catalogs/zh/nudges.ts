import type { nudges as en } from "../en/nudges.js";
import type { Translation } from "../../index.js";

export const nudges: Translation<typeof en> = {
  closedReminderTitle: "关于已收藏活动的提醒",
  closedReminderBody: "目前无法查看详情。",
  layoverChangedTitle: "你的中转选项有变化",
  layoverMovedTitle: "你的中转时段有变化",
  layoverVerdict: "能否离开机场的判断有变化",
  layoverReturnState: "返回状态有变化",
  layoverTier: "中转等级有变化",
  layoverOptionsLost: { other: "{count} 个计划中的选项不再合适" },
  layoverOptionsGained: { other: "有 {count} 个新的合适选项" },
  layoverUsableTime: { other: "可用时间变动 {count} 分钟" },
  layoverDeadline: { other: "返回时限变动 {count} 分钟" },
  layoverReasonCodes: "新的原因：{codes}",
};
