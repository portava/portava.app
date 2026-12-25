import type { memoryAction as en } from "../en/memoryAction.js";
import type { Translation } from "../../index.js";

export const memoryAction: Translation<typeof en> = {
  saved: "已保存",
  recordedOn: "这段回忆的记录：{date}在 {place}。",
  recorded: "这段回忆的记录：在 {place}。",
  pastOnly: "来自这段回忆，是过去的记录，不代表现在",
  openNow: "{place} 现在营业中。",
  closedNow: "{place} 现在不营业。",
  checkedVia: "于 {at} 通过 {source} 核实",
  noCoordinates: "这个地点没有保存坐标，因此无法确认任何实时记录属于这个地点，也无法说明它现在是否营业。",
  noLiveRecord: "没有实时记录被确认为这个地点，或没有实时来源响应，因此无法说明它现在是否营业。",
  noHours: "{place}：实时来源有响应，但没有公布营业时间。",
  bothClaims: "这是两条独立的信息：一条是历史记录，一条是刚核实的现状。请勿把其中一条当作另一条的依据。",
  historicalOnly: "仅为历史记录。它说明的是曾经去过哪里，而不是那里现在的情况。由于没有最新的核实信息，无法对现状作出任何说明。",
  tripsUnread: "无法读取你的旅行，因此没有核对空闲时间。",
  noTripChosen: "没有选择旅行，因此没有核对空闲时间。",
  freeTimeUnread: "无法核对这次旅行的空闲时间。",
  whereItHappened: "这段回忆发生的地方",
};
