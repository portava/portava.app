import type { confidence as en } from "../en/confidence.js";
import type { Translation } from "../../index.js";

export const confidence: Translation<typeof en> = {
  verified_live: "已实时核实",
  community_reported: "社区反馈",
  historical: "历史数据",
  ai_inference: "AI 推断",
  cantVerify: "目前无法核实实时状态，改为显示最后已知的信息。",
  listingUnmatched: "刚刚获取的 Foursquare 信息，未与 Portava 的地点匹配，因此未经实时核实。",
  listingMatched: "已与实时的 Foursquare 记录匹配（名称相同，且在此地点 150 m 以内）。",
  ticketListing: "刚刚获取的 Ticketmaster 信息，不是 Portava 的活动，因此未经实时核实。",
  columnCategory: "类别",
  columnCity: "城市",
  columnRating: "评分",
};
