import type { weather as en } from "../en/weather.js";
import type { Translation } from "../../index.js";

export const weather: Translation<typeof en> = {
  clear: "سماء صافية",
  partlyCloudy: "غائم جزئيًا",
  foggy: "ضباب",
  rain: "مطر",
  snow: "ثلج",
  showers: "زخات مطر",
  thunderstorms: "عواصف رعدية",
};
