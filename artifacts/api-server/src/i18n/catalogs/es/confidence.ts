import type { confidence as en } from "../en/confidence.js";
import type { Translation } from "../../index.js";

export const confidence: Translation<typeof en> = {
  verified_live: "Verificado en vivo",
  community_reported: "Informado por la comunidad",
  historical: "Histórico",
  ai_inference: "Deducción de la IA",
  cantVerify: "El estado en vivo no se puede verificar en este momento: se muestra la última información conocida.",
  listingUnmatched: "Una ficha de Foursquare obtenida ahora mismo; no corresponde a un lugar de Portava, así que no está verificada en vivo.",
  listingMatched: "Coincide con una ficha actual de Foursquare (mismo nombre, a menos de 150 m de este lugar).",
  ticketListing: "Un anuncio de Ticketmaster obtenido ahora mismo; no es un evento de Portava, así que no está verificado en vivo.",
  columnCategory: "Categoría",
  columnCity: "Ciudad",
  columnRating: "Valoración",
};
