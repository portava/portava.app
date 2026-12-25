import type { refundRequest as en } from "../en/refundRequest.js";
import type { Translation } from "../../index.js";

export const refundRequest: Translation<typeof en> = {
  reason: "Motivo: {reason}",
  cancelled: "A reserva foi cancelada",
  noShow: "O Buddy não apareceu",
  notAsAgreed: "O serviço não foi como combinado",
  wrongCharge: "O valor ou o número de pagamentos está errado",
  other: "Outro motivo",
  addedAt: "Acrescentado em {at} UTC: {said}",
  addedByPortava: "Acrescentado pelo Portava: esta reserva foi cancelada, e houve cobrança por ela.",
};
