import type { weather as en } from "../en/weather.js";
import type { Translation } from "../../index.js";

export const weather: Translation<typeof en> = {
  clear: "맑음",
  partlyCloudy: "구름 조금",
  foggy: "안개",
  rain: "비",
  snow: "눈",
  showers: "소나기",
  thunderstorms: "뇌우",
};
