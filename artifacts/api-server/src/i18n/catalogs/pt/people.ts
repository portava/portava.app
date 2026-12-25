import type { people as en } from "../en/people.js";
import type { Translation } from "../../index.js";

export const people: Translation<typeof en> = {
  bothGoingTo: "Vocês vão para {place}",
  followsYou: "Segue você",
  mutuals: { one: "{count} conexão em comum", other: "{count} conexões em comum" },
  traveledTogether: "Vocês viajaram juntos recentemente",
  sharesYourStyle: "Tem seu estilo de viagem",
};
