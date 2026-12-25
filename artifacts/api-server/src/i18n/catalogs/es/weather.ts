import type { weather as en } from "../en/weather.js";
import type { Translation } from "../../index.js";

export const weather: Translation<typeof en> = {
  clear: "Cielo despejado",
  partlyCloudy: "Parcialmente nublado",
  foggy: "Niebla",
  rain: "Lluvia",
  snow: "Nieve",
  showers: "Chubascos",
  thunderstorms: "Tormentas",
};
