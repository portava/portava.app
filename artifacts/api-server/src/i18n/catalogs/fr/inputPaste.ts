import type { inputPaste as en } from "../en/inputPaste.js";
import type { Translation } from "../../index.js";

export const inputPaste: Translation<typeof en> = {
  coordinates: "Coordonnées collées",
  mapLink: "Lien de carte",
  line: "Ligne collée",
  eventLink: "Lien d’événement",
  shortMapLink: "Lien de carte raccourci",
  link: "Lien",
  flight: "Informations de vol",
  hotel: "Réservation d’hôtel",
  event: "Événement : {title}",
  shortLinkUnread: "Les liens de carte raccourcis ne peuvent pas être lus. Ouvrez le lien et copiez l’adresse complète depuis le navigateur.",
  otherLinkUnread: "Ce lien ne vient pas d’une carte que nous pouvons lire (Google Maps, Apple Maps, OpenStreetMap).",
  flightNotPlace: "Les informations de vol ne peuvent pas être ajoutées comme lieu. Ajoutez plutôt la ville de destination.",
  bookingWithoutPlace: "Impossible de trouver le nom ou l’adresse de l’établissement dans cette réservation.",
  noAnswer: "Impossible de vérifier cet élément : la recherche de lieux n’a pas répondu.",
  lookupFailed: "Impossible de vérifier cet élément : la recherche de lieux a échoué.",
  pointUnnamed: "Impossible de nommer ce point : la recherche de lieux n’a pas répondu.",
  unchecked: "Impossible de vérifier cet élément.",
  eventUnchecked: "Impossible de vérifier ce lien d’événement.",
};
