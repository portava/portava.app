import type { refundRequest as en } from "../en/refundRequest.js";
import type { Translation } from "../../index.js";

export const refundRequest: Translation<typeof en> = {
  reason: "Motif : {reason}",
  cancelled: "La réservation a été annulée",
  noShow: "Le Buddy n’est pas venu",
  notAsAgreed: "La prestation n’était pas celle convenue",
  wrongCharge: "Le montant ou le nombre de paiements est incorrect",
  other: "Autre chose",
  addedAt: "Ajouté à {at} UTC : {said}",
  addedByPortava: "Ajouté par Portava : cette réservation, pour laquelle de l’argent a été encaissé, a été annulée.",
};
