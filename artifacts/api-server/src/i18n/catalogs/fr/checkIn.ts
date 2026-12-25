import type { checkIn as en } from "../en/checkIn.js";
import type { Translation } from "../../index.js";

export const checkIn: Translation<typeof en> = {
  waitlisted: "L’événement est complet : vous êtes maintenant sur la liste d’attente",
  alreadyWaitlisted: "Vous êtes déjà sur la liste d’attente",
  reported: "Signalement envoyé",
  closedEvent: "Un événement qui ne vous est pas ouvert",
  revealAfterAcceptance: "Le lieu exact du rendez-vous est révélé après acceptation",
  revealByHost: "Le lieu exact sera partagé quand l’organisateur le révélera",
  exactShared: "Lieu exact partagé",
  checkedInLate: "Votre check-in est fait (arrivée tardive enregistrée).",
  checkedIn: "Votre check-in est fait ! 🎉",
  noGeofence: "Aucune zone de check-in définie",
  not_checked_in: "Check-in non fait",
  on_the_way: "En route",
  nearby: "À proximité",
  arrived: "Sur place",
  late: "Sur place (en retard)",
  no_show: "Absence non signalée",
  left: "Départ",
  unknown: "Inconnu",
  notShared: "Pas encore partagé",
  seenLongAgo: "Dernière activité il y a un certain temps",
  justNow: "À l’instant",
  minutesAgo: { one: "Il y a {count} min", other: "Il y a {count} min" },
  hoursAgo: { one: "Il y a {count} h", other: "Il y a {count} h" },
  overADayAgo: "Il y a plus d’un jour",
};
