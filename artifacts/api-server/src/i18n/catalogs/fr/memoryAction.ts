import type { memoryAction as en } from "../en/memoryAction.js";
import type { Translation } from "../../index.js";

export const memoryAction: Translation<typeof en> = {
  saved: "Enregistré",
  recordedOn: "Ce souvenir indique une présence à {place} : {date}.",
  recorded: "Ce souvenir indique une présence à {place}.",
  pastOnly: "d’après le souvenir : une trace du passé, pas du présent",
  openNow: "{place} : ouvert en ce moment.",
  closedNow: "{place} : fermé en ce moment.",
  checkedVia: "vérifié à {at} via {source}",
  noCoordinates: "Ce lieu n’a pas de coordonnées enregistrées ; aucune fiche en direct ne peut donc être confirmée comme étant ce lieu, et rien ne peut être dit sur son ouverture actuelle.",
  noLiveRecord: "Aucune fiche en direct n’a été confirmée comme étant ce lieu, ou aucune source en direct n’a répondu ; rien ne peut donc être dit sur son ouverture actuelle.",
  noHours: "{place} : une source en direct a répondu mais ne publie pas d’horaires d’ouverture.",
  bothClaims: "Deux informations distinctes : l’une passée, l’autre relevée récemment. Ne présentez aucune des deux comme preuve de l’autre.",
  historicalOnly: "Passé uniquement. Cela indique où la personne est allée, pas ce qui est vrai là-bas maintenant : aucun relevé récent n’était disponible, rien ne peut donc être affirmé sur la situation actuelle.",
  tripsUnread: "Impossible de lire vos voyages, le temps libre n’a donc pas été vérifié.",
  noTripChosen: "Aucun voyage n’a été choisi, le temps libre n’a donc pas été vérifié.",
  freeTimeUnread: "Impossible de vérifier le temps libre de ce voyage.",
  whereItHappened: "Où ce souvenir a eu lieu",
};
