import type { trailStatus as en } from "../en/trailStatus.js";
import type { Translation } from "../../index.js";

export const trailStatus: Translation<typeof en> = {
  active: "Ativo",
  freshToday: "Atualizado hoje",
  needsUpdates: "Precisa de atualizações",
  seasonal: "Sazonal",
  quietNow: "Tranquilo agora",
};
