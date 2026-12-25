import type { weather as en } from "../en/weather.js";
import type { Translation } from "../../index.js";

export const weather: Translation<typeof en> = {
  clear: "Ciel dégagé",
  partlyCloudy: "Partiellement nuageux",
  foggy: "Brouillard",
  rain: "Pluie",
  snow: "Neige",
  showers: "Averses",
  thunderstorms: "Orages",
};
