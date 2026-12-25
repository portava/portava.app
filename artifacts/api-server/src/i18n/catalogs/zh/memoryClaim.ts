import type { memoryClaim as en } from "../en/memoryClaim.js";
import type { Translation } from "../../index.js";

export const memoryClaim: Translation<typeof en> = {
  placeAndDate: "已记录：“{title}”，{place}，{date}。",
  placeOnly: "已记录：“{title}”，{place}。没有记录日期。",
  dateOnly: "已记录：“{title}”，{date}。没有记录地点。",
  dateHiddenPlace: "已记录：“{title}”，{date}。地点未向此用户分享。",
  hiddenPlace: "已记录：“{title}”。没有记录日期。地点未向此用户分享。",
  neither: "已记录：“{title}”。地点和日期均未记录。",
  untitled: "一段未命名的回忆",
};
