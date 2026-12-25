import type { nudges as en } from "../en/nudges.js";
import type { Translation } from "../../index.js";

export const nudges: Translation<typeof en> = {
  closedReminderTitle: "Rappel d’un événement enregistré",
  closedReminderBody: "Les détails ne sont pas disponibles pour le moment.",
  layoverChangedTitle: "Vos options d’escale ont changé",
  layoverMovedTitle: "Votre créneau d’escale a changé",
  layoverVerdict: "la réponse sur la sortie de l’aéroport a changé",
  layoverReturnState: "la situation du retour a changé",
  layoverTier: "le niveau de l’escale a changé",
  layoverOptionsLost: { one: "{count} option prévue ne convient plus", other: "{count} options prévues ne conviennent plus" },
  layoverOptionsGained: { one: "{count} nouvelle option convient", other: "{count} nouvelles options conviennent" },
  layoverUsableTime: { one: "temps utilisable modifié ({count} min)", other: "temps utilisable modifié ({count} min)" },
  layoverDeadline: { one: "heure limite de retour modifiée ({count} min)", other: "heure limite de retour modifiée ({count} min)" },
  layoverReasonCodes: "nouvelles raisons : {codes}",
};
