import type { trailStatus as en } from "../en/trailStatus.js";
import type { Translation } from "../../index.js";

export const trailStatus: Translation<typeof en> = {
  active: "Activo",
  freshToday: "Con novedades hoy",
  needsUpdates: "Necesita novedades",
  seasonal: "De temporada",
  quietNow: "Tranquilo ahora mismo",
};
