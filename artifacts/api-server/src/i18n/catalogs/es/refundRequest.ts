import type { refundRequest as en } from "../en/refundRequest.js";
import type { Translation } from "../../index.js";

export const refundRequest: Translation<typeof en> = {
  reason: "Motivo: {reason}",
  cancelled: "La reserva se canceló",
  noShow: "El Buddy no vino",
  notAsAgreed: "El servicio no fue como se acordó",
  wrongCharge: "El importe o el número de pagos es incorrecto",
  other: "Otro motivo",
  addedAt: "Añadido el {at} UTC: {said}",
  addedByPortava: "Añadido por Portava: esta reserva se canceló y se cobró dinero por ella.",
};
