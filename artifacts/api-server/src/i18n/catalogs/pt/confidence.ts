import type { confidence as en } from "../en/confidence.js";
import type { Translation } from "../../index.js";

export const confidence: Translation<typeof en> = {
  verified_live: "Verificado ao vivo",
  community_reported: "Informado pela comunidade",
  historical: "Dados históricos",
  ai_inference: "Dedução da IA",
  cantVerify: "Não é possível verificar a situação ao vivo no momento. Mostramos a última informação conhecida.",
  listingUnmatched: "Um registro do Foursquare consultado agora; não corresponde a um lugar do Portava, por isso não está verificado ao vivo.",
  listingMatched: "Corresponde a um registro ao vivo do Foursquare (mesmo nome, a até 150 m deste lugar).",
  ticketListing: "Um anúncio do Ticketmaster consultado agora; não é um evento do Portava, por isso não está verificado ao vivo.",
  columnCategory: "Categoria",
  columnCity: "Cidade",
  columnRating: "Avaliação",
};
