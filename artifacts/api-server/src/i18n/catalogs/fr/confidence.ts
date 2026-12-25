import type { confidence as en } from "../en/confidence.js";
import type { Translation } from "../../index.js";

export const confidence: Translation<typeof en> = {
  verified_live: "Vérifié en direct",
  community_reported: "Info de la communauté",
  historical: "Données passées",
  ai_inference: "Déduction de l’IA",
  cantVerify: "La situation en direct ne peut pas être vérifiée pour le moment : voici les dernières informations connues.",
  listingUnmatched: "Fiche Foursquare récupérée à l’instant ; elle ne correspond à aucun lieu Portava et n’est donc pas vérifiée en direct.",
  listingMatched: "Correspond à une fiche Foursquare en direct (même nom, à moins de 150 m de ce lieu).",
  ticketListing: "Annonce Ticketmaster récupérée à l’instant ; ce n’est pas un événement Portava, elle n’est donc pas vérifiée en direct.",
  columnCategory: "Catégorie",
  columnCity: "Ville",
  columnRating: "Note",
};
