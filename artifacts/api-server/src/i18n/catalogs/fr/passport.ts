import type { passport as en } from "../en/passport.js";
import type { Translation } from "../../index.js";

export const passport: Translation<typeof en> = {
  home: "Pas en voyage",
  travelingIn: "En voyage · {city}",
  traveling: "En voyage",
  exploring: "En exploration",
  openToPlans: "Disponible pour un programme",
  atEventIn: "À un événement · {city}",
  atEvent: "À un événement",
  withCrew: "Avec le groupe",
  unavailable: "Indisponible",
  noOverlap: "Rien en commun pour l’instant",
  someOverlap: "Quelques points communs",
  goodOverlap: "Pas mal de points communs en voyage",
  strongOverlap: "Beaucoup de points communs en voyage",
  sameCity: "Dans la même ville",
  freeTonight: "Libres tous les deux ce soir",
  mutualFollows: { one: "{count} abonnement en commun", other: "{count} abonnements en commun" },
  sharedCities: { one: "{count} ville en commun", other: "{count} villes en commun" },
  sharedInterests: "Centres d’intérêt communs",
  tripsTogether: { one: "{count} voyage ensemble", other: "{count} voyages ensemble" },
  sameDestination: "En route vers le même endroit",
  sharedMoments: { one: "{count} moment partagé", other: "{count} moments partagés" },
  days: { one: "{count} jour", other: "{count} jours" },
};
