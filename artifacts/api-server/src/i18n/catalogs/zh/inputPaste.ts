import type { inputPaste as en } from "../en/inputPaste.js";
import type { Translation } from "../../index.js";

export const inputPaste: Translation<typeof en> = {
  coordinates: "粘贴的坐标",
  mapLink: "地图链接",
  line: "粘贴的一行",
  eventLink: "活动链接",
  shortMapLink: "地图短链接",
  link: "链接",
  flight: "航班信息",
  hotel: "酒店预订",
  event: "活动：{title}",
  shortLinkUnread: "无法读取地图短链接。请打开链接，再从浏览器复制完整地址。",
  otherLinkUnread: "这个链接不是来自我们能读取的地图（Google 地图、Apple 地图、OpenStreetMap）。",
  flightNotPlace: "航班信息不能作为地点添加。请改为添加目的地城市。",
  bookingWithoutPlace: "我们无法在这份预订中找到住处的名称或地址。",
  noAnswer: "我们无法核对这一项，地点查询没有响应。",
  lookupFailed: "我们无法核对这一项，地点查询失败。",
  pointUnnamed: "我们无法确定这个位置的名称，地点查询没有响应。",
  unchecked: "我们无法核对这一项。",
  eventUnchecked: "我们无法核对这个活动链接。",
};
