import type { weather as en } from "../en/weather.js";
import type { Translation } from "../../index.js";

export const weather: Translation<typeof en> = {
  clear: "Trời quang",
  partlyCloudy: "Có mây rải rác",
  foggy: "Sương mù",
  rain: "Mưa",
  snow: "Tuyết",
  showers: "Mưa rào",
  thunderstorms: "Dông",
};
