import type { tripInfo as en } from "../en/tripInfo.js";
import type { Translation } from "../../index.js";

export const tripInfo: Translation<typeof en> = {
  straightLine: "路程时间是按直线距离计算的最短时间，并非实测路线。显示为可行的安排，实际仍可能行不通。",
  allRouted: "路程时间是按出发时间规划路线得出的预估。显示为可行的安排仍可能受到影响。",
  someRouted: "部分路程时间是规划路线得出的预估；其余是按直线距离计算的最短时间，并非实测路线。显示为可行的安排，实际仍可能行不通。",
  emergencyNumbers: "抵达后请在当地确认紧急电话，不同地区的号码不同，也可能变更。",
  entryRules: "入境和签证规定可能随时变更，不另行通知。Portava 显示的是经整理并注明最近核实日期的信息，出行前请务必向政府官方来源确认。",
  addLanding: "添加带有降落时间的航班预订，即可显示抵达看板。",
  reviewDraft: "请检查并确认，以创建这次旅行。",
  privatePlan: "私密计划",
  planNotLoaded: "计划未加载",
  beforeTrip: "旅行前",
  afterTrip: "旅行后",
  tripDay: "第 {number} 天",
  madeItTo: "你去了 {plan} 吗？",
  madeItToThatPlan: "那项计划你去了吗？",
  fromSuggestion: "来自建议：{why}",
  fromIdeas: "从空闲时间的想法中添加。",
};
