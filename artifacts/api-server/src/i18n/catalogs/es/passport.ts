import type { passport as en } from "../en/passport.js";
import type { Translation } from "../../index.js";

export const passport: Translation<typeof en> = {
  home: "Sin viajar ahora",
  travelingIn: "De viaje · {city}",
  traveling: "De viaje",
  exploring: "Explorando",
  openToPlans: "Con ganas de planes",
  atEventIn: "En un evento · {city}",
  atEvent: "En un evento",
  withCrew: "Con el grupo",
  unavailable: "No disponible",
  noOverlap: "Todavía sin coincidencias",
  someOverlap: "Algunas coincidencias",
  goodOverlap: "Buenas coincidencias de viaje",
  strongOverlap: "Muchas coincidencias de viaje",
  sameCity: "Ambos en la misma ciudad",
  freeTonight: "Ambos libres esta noche",
  mutualFollows: { one: "{count} persona en común", other: "{count} personas en común" },
  sharedCities: { one: "{count} ciudad en común", other: "{count} ciudades en común" },
  sharedInterests: "Intereses en común",
  tripsTogether: { one: "{count} viaje en común", other: "{count} viajes en común" },
  sameDestination: "Ambos van al mismo lugar",
  sharedMoments: { one: "{count} momento compartido", other: "{count} momentos compartidos" },
  days: { one: "{count} día", other: "{count} días" },
};
