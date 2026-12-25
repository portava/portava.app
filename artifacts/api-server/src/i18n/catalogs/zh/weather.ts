import type { weather as en } from "../en/weather.js";
import type { Translation } from "../../index.js";

export const weather: Translation<typeof en> = {
  clear: "晴朗",
  partlyCloudy: "局部多云",
  foggy: "有雾",
  rain: "有雨",
  snow: "有雪",
  showers: "阵雨",
  thunderstorms: "雷雨",
};
