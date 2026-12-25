import type { weather as en } from "../en/weather.js";
import type { Translation } from "../../index.js";

export const weather: Translation<typeof en> = {
  clear: "Céu limpo",
  partlyCloudy: "Parcialmente nublado",
  foggy: "Neblina",
  rain: "Chuva",
  snow: "Neve",
  showers: "Pancadas de chuva",
  thunderstorms: "Tempestades",
};
