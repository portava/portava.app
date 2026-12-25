import type { claimType as en } from "../en/claimType.js";
import type { Translation } from "../../index.js";

export const claimType: Translation<typeof en> = {
  crowd_level: "affluence",
  crowd_trajectory: "évolution de l’affluence",
  crowd_mix: "type de clientèle",
  crowd_direction: "sens de déplacement de la foule",
  crowd: "affluence",
  queue_wait: "temps d’attente dans la file",
  service_wait: "attente du service",
  access_walk_in: "accès sans réservation",
  access_reservation: "réservation",
  access_dress: "tenue demandée",
  price_cover: "prix d’entrée",
  price: "prix",
  music_current: "musique en cours",
  inventory_status: "disponibilité des produits",
  transit_condition: "conditions de circulation",
  experience_next_move: "prochaine destination des visiteurs",
  vibe_state: "ambiance",
  vibe: "ambiance",
  event_status: "état de l’événement",
  closure_state: "ouverture ou fermeture",
  structural: "informations de base du lieu",
};
