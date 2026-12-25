import type { heartbeat as en } from "../en/heartbeat.js";
import type { Translation } from "../../index.js";

export const heartbeat: Translation<typeof en> = {
  overlaps: "“{first}”（{start}–{end}）与 {time} 的“{second}”时间重叠。",
  shortGap: "“{first}”于 {end} 结束，“{second}”于 {time} 开始，中间只有 {gap}，但路上大约需要 {min}。",
  weatherClash: "{day}的“{title}”与天气预报冲突（{weather}，{mm} mm）：这是户外计划。",
  meetupCancelled: "“{title}”关联的聚会已取消。",
  cancelled: "“{title}”已取消。",
  cancelledNote: "“{title}”已取消：{note}。",
  delayed: "“{title}”的交通延误约 {min}。",
  delayedNote: "“{title}”的交通延误约 {min}：{note}。",
  mayBeClosed: "“{title}”在计划的时间可能不营业。",
  mayBeClosedNote: "“{title}”在计划的时间可能不营业：{note}。",
  startLater: "{issue}建议将“{title}”推迟 {min} 开始。",
  startEarlier: "{issue}建议将“{title}”提前 {min} 开始，以留出间隔。",
  shiftLater: "{issue}建议将它推迟 {min}。",
  markCancelled: "{issue}建议将它标记为已取消。其他计划保持不变。",
  markCancelledMoveUp: "{issue}建议将它标记为已取消，并把“{title}”提前，利用空出的时间。其他计划保持不变。",
  indoorInstead: "{issue}可以考虑室内备选，或改到其他日子。",
  markTentative: "{issue}建议先标记为待定，直到确认营业时间。",
  rainOn: "{day}有雨",
  rainOnDetail: "{weather}，{mm} mm。当天的计划可能需要室内备选。",
  gone: "{title}：该项目已不存在",
  fixed: "{title}：该项目为固定项目，不会自动移动",
  notPermitted: "{title}：你的自动调整设置不允许",
};
