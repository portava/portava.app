import type { people as en } from "../en/people.js";
import type { Translation } from "../../index.js";

export const people: Translation<typeof en> = {
  bothGoingTo: "Ambos van a {place}",
  followsYou: "Te sigue",
  mutuals: { one: "{count} persona en común", other: "{count} personas en común" },
  traveledTogether: "Viajaron juntos hace poco",
  sharesYourStyle: "Comparte tu estilo de viaje",
};
