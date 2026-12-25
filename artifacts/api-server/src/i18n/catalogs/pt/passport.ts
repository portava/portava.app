import type { passport as en } from "../en/passport.js";
import type { Translation } from "../../index.js";

export const passport: Translation<typeof en> = {
  home: "Não está viajando",
  travelingIn: "Viajando · {city}",
  traveling: "Viajando",
  exploring: "Explorando",
  openToPlans: "Disponível para planos",
  atEventIn: "Em um evento · {city}",
  atEvent: "Em um evento",
  withCrew: "Com o grupo",
  unavailable: "Indisponível",
  noOverlap: "Nada em comum ainda",
  someOverlap: "Algo em comum",
  goodOverlap: "Boa afinidade de viagem",
  strongOverlap: "Grande afinidade de viagem",
  sameCity: "Vocês estão na mesma cidade",
  freeTonight: "Vocês têm a noite de hoje livre",
  mutualFollows: { one: "{count} contato em comum", other: "{count} contatos em comum" },
  sharedCities: { one: "{count} cidade em comum", other: "{count} cidades em comum" },
  sharedInterests: "Interesses em comum",
  tripsTogether: { one: "{count} viagem em comum", other: "{count} viagens em comum" },
  sameDestination: "Vocês vão para o mesmo lugar",
  sharedMoments: { one: "{count} momento compartilhado", other: "{count} momentos compartilhados" },
  days: { one: "{count} dia", other: "{count} dias" },
};
