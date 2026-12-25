import type { claimType as en } from "../en/claimType.js";
import type { Translation } from "../../index.js";

export const claimType: Translation<typeof en> = {
  crowd_level: "afluencia",
  crowd_trajectory: "evolución de la afluencia",
  crowd_mix: "tipo de público",
  crowd_direction: "hacia dónde va la gente",
  crowd: "afluencia",
  queue_wait: "tiempo de cola",
  service_wait: "espera del servicio",
  access_walk_in: "entrada sin reserva",
  access_reservation: "reserva previa",
  access_dress: "código de vestimenta",
  price_cover: "precio de entrada",
  price: "precio",
  music_current: "música actual",
  inventory_status: "disponibilidad de productos",
  transit_condition: "estado del transporte",
  experience_next_move: "adónde va la gente después",
  vibe_state: "ambiente",
  vibe: "ambiente",
  event_status: "estado del evento",
  closure_state: "abierto o cerrado",
  structural: "datos básicos del lugar",
};
