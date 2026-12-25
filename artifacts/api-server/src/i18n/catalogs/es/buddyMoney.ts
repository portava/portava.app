import type { buddyMoney as en } from "../en/buddyMoney.js";
import type { Translation } from "../../index.js";

export const buddyMoney: Translation<typeof en> = {
  nothingCollected: "No se ha cobrado ningún pago: el cobro en la app no está conectado, así que todos los totales cobrados son 0.",
  someCollected: "Las reservas pagadas en la app muestran lo que se te abonó, una vez descontados la comisión, los reembolsos y las disputas. Las demás reservas y la comisión que se muestra son estimaciones.",
  allEstimates: "Todas las cifras son estimaciones.",
  cashNotCharged: "El resto en efectivo se registra, pero no se cobra.",
  payoutsNotConnected: "El sistema de pagos al Buddy no está conectado.",
  notPaidOut: "Estimado: pago al Buddy no realizado",
  credited: "Pagado en la app: abonado una vez descontados la comisión, los reembolsos y las disputas",
  taxNote: "Los documentos fiscales todavía no están disponibles. Lleva tu propio registro de ingresos a efectos fiscales. Está previsto un resumen fiscal en una versión futura.",
  service: "Precio del servicio",
  tip: "Propina (100 % para tu Buddy, sin comisión de la plataforma)",
  tax: "Impuestos",
  total: "Total que se cobra ahora",
  commission: "Comisión de Portava ({rate} del precio del servicio; se paga de ese precio, no se suma a tu total)",
  buddyReceives: "Tu Buddy recibe (el servicio menos la comisión, más la propina si la hay)",
  refundPolicy: "Reembolso completo si tu Buddy cancela, si el servicio no está disponible, si se confirma una denuncia de seguridad o si cancelas antes de que empiece el servicio. Una vez empezado el servicio, contacta con soporte. Las comisiones se reembolsan junto con el pago cuando corresponde un reembolso.",
  paymentSubmitted: "Pago enviado. Tu reserva se marcará como pagada cuando el proveedor de pagos lo confirme.",
  bankConfirms: "Tu banco todavía tiene que confirmar el pago que iniciaste antes, con la tarjeta que usaste entonces. La tarjeta que elijas ahora no se usa.",
  refundIssued: "Reembolso emitido. Será definitivo cuando el proveedor de pagos lo confirme.",
  refundIssuedBefore: "Este reembolso ya se había emitido.",
  refundAskedBefore: "Este reembolso ya se había pedido. Será definitivo cuando el proveedor de pagos lo confirme.",
  pendingCancelled: "El pago pendiente se canceló. No se te cobró nada.",
  pendingCancelledOtherStays: "El pago pendiente se canceló. No se cobró. Nada cambió en lo que se pagó antes.",
  stillOpen: "Otro intento de pago de esta reserva sigue abierto en el proveedor de pagos y todavía podría completarse. Vuelve a pedirlo dentro de poco para que se cancele.",
  nothingToAsk: "No hace falta pedir nada más por ahora.",
};
