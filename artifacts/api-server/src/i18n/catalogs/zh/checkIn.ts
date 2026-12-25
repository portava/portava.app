import type { checkIn as en } from "../en/checkIn.js";
import type { Translation } from "../../index.js";

export const checkIn: Translation<typeof en> = {
  waitlisted: "活动人数已满，你已加入候补名单",
  alreadyWaitlisted: "你已在候补名单中",
  reported: "举报已提交",
  closedEvent: "未对你开放的活动",
  revealAfterAcceptance: "接受后显示确切的集合地点",
  revealByHost: "主办人公开后将共享确切位置",
  exactShared: "已共享确切位置",
  checkedInLate: "你已签到（已记录为迟到）。",
  checkedIn: "你已签到！🎉",
  noGeofence: "未设置签到区域",
  not_checked_in: "未签到",
  on_the_way: "在路上",
  nearby: "在附近",
  arrived: "已到达",
  late: "已到达（迟到）",
  no_show: "未到场",
  left: "已离开",
  unknown: "未知",
  notShared: "尚未共享",
  seenLongAgo: "很久以前在线",
  justNow: "刚刚",
  minutesAgo: { other: "{count} 分钟前" },
  hoursAgo: { other: "{count} 小时前" },
  overADayAgo: "一天多以前",
};
