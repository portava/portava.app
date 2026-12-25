import type { help as en } from "../en/help.js";
import type { Translation } from "../../index.js";

export const help: Translation<typeof en> = {
  stored: "我们正在通知你的主办人。只会通知主办人，不会通知圈子里的其他人。注意安全。",
  self: "你就是这里的主办人，因此没有发送主办人警报。请打开平安返回，或直接联系你信任的人。",
  no_host: "这里没有关联的主办人，因此没有发送主办人警报。请打开平安返回，或直接联系你信任的人。",
  nobody: "你的求助已保存，但我们无法通知你的主办人。请直接联系主办人。",
  uncertain: "你的求助已保存，但我们无法确认主办人是否已收到警报。请直接联系主办人。",
  unreachable: "你的求助已保存，但主办人目前无法接收警报。请直接联系主办人。",
  contactsNotSaved: "你的计时器已保存。监测尚未开始。我们无法保存你信任的联系人，他们不会收到警报，请重新添加。",
  alertsUncertain: "我们无法确认所有人都已收到警报。如果可以，请直接联系某个人。",
  aTraveler: "一位旅行者",
  areaUnavailable: "位置暂时不可用",
  areaUnknown: "位置未知",
  nightlife_plan: "夜生活计划",
  late_night_activity: "深夜开始的活动",
  solo_activity: "独自出行",
  location_caution_flag: "有旅行警示的地区",
  location_caution_unknown: "旅行警示无法核实的地区",
  new_city: "初次探索的城市",
};
