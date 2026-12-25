import type { weather as en } from "../en/weather.js";
import type { Translation } from "../../index.js";

export const weather: Translation<typeof en> = {
  clear: "晴れ",
  partlyCloudy: "晴れ時々くもり",
  foggy: "霧",
  rain: "雨",
  snow: "雪",
  showers: "にわか雨",
  thunderstorms: "雷雨",
};
