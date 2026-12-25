import type { weather as en } from "../en/weather.js";
import type { Translation } from "../../index.js";

export const weather: Translation<typeof en> = {
  clear: "ท้องฟ้าแจ่มใส",
  partlyCloudy: "มีเมฆบางส่วน",
  foggy: "มีหมอก",
  rain: "ฝนตก",
  snow: "หิมะตก",
  showers: "ฝนตกเป็นช่วงๆ",
  thunderstorms: "พายุฝนฟ้าคะนอง",
};
