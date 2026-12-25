import type { memoryText as en } from "../en/memoryText.js";
import type { Translation } from "../../index.js";

export const memoryText: Translation<typeof en> = {
  title: "“{title}”",
  fromDate: "{date}的回忆",
  inPlace: "在 {place} 的回忆",
  place: "在 {place}",
  photos: { other: "{count} 张照片" },
  andPeople: { other: "和 {count} 人一起" },
  people: { other: "和 {count} 人一起" },
  caption: "你写道：“{caption}”",
  nothing: "这段回忆还没有可以总结的内容。",
  aiDisclosure: "可选的 AI 摘要。当你请求生成时，Portava 会把这一段回忆的少量事实发送给 AI 服务（OpenAI，通过我们托管服务商的 AI 集成），用于起草简短摘要：你原样写下的标题和说明、日期、回忆中保存的城市和国家/地区（如果你设置为显示较少的位置信息，则发送更少或不发送），以及照片和被标记的人的数量。地图坐标、你标记的人的姓名、照片说明以及其他人写的任何内容，都绝不会发送。你设为不再主动展示、永久保持私密或不用于个性化推荐的回忆，也绝不会发送。草稿会与这些事实核对，只显示给你，并且除非你选择使用，否则 Portava 不会保存。你可以随时关闭此功能。",
  control_DO_NOT_RESURFACE: "“不再主动展示”",
  control_DO_NOT_INCLUDE_IN_RECAPS: "“不纳入回顾”",
  control_KEEP_PRIVATE_FOREVER: "“永久保持私密”",
  control_RETAIN_BUT_DO_NOT_PERSONALIZE: "“不用于个性化推荐”",
  notSent: "这段回忆已设为{names}，因此不会发送给 AI。你可以在这段回忆的设置中更改。",
  returningTo: "重返 {id}",
  travellingWith: "与 {id} 同行",
};
