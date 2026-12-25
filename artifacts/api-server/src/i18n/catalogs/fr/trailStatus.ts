import type { trailStatus as en } from "../en/trailStatus.js";
import type { Translation } from "../../index.js";

export const trailStatus: Translation<typeof en> = {
  active: "Actif",
  freshToday: "À jour aujourd’hui",
  needsUpdates: "À mettre à jour",
  seasonal: "Saisonnier",
  quietNow: "Calme en ce moment",
};
