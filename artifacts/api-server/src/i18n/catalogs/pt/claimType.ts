import type { claimType as en } from "../en/claimType.js";
import type { Translation } from "../../index.js";

export const claimType: Translation<typeof en> = {
  crowd_level: "quantidade de gente",
  crowd_trajectory: "evolução do movimento",
  crowd_mix: "tipo de público",
  crowd_direction: "para onde as pessoas estão indo",
  crowd: "quantidade de gente",
  queue_wait: "tempo de fila",
  service_wait: "espera pelo atendimento",
  access_walk_in: "entrada sem reserva",
  access_reservation: "reservas",
  access_dress: "traje exigido",
  price_cover: "preço da entrada",
  price: "preço",
  music_current: "música tocando agora",
  inventory_status: "disponibilidade de produtos",
  transit_condition: "situação do transporte",
  experience_next_move: "para onde ir depois",
  vibe_state: "vibe do lugar",
  vibe: "vibe",
  event_status: "situação do evento",
  closure_state: "aberto ou fechado",
  structural: "informações básicas do lugar",
};
