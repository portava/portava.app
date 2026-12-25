import type { buddyMoney as en } from "../en/buddyMoney.js";
import type { Translation } from "../../index.js";

export const buddyMoney: Translation<typeof en> = {
  nothingCollected: "Nenhum pagamento foi recebido: a cobrança no app não está conectada, por isso todos os totais recebidos são 0.",
  someCollected: "As reservas pagas no app mostram o que foi creditado a você, depois de comissão, reembolsos e disputas. As outras reservas e a taxa mostrada são estimativas.",
  allEstimates: "Todos os valores são estimativas.",
  cashNotCharged: "O restante em dinheiro é registrado, mas não é cobrado pelo app.",
  payoutsNotConnected: "O sistema de repasses não está conectado.",
  notPaidOut: "Estimativa: repasse ainda não processado",
  credited: "Pago no app: creditado depois de comissão, reembolsos e disputas",
  taxNote: "Os documentos fiscais ainda não estão disponíveis. Guarde seus próprios registros de ganhos para fins fiscais. Um resumo fiscal está previsto para uma versão futura.",
  service: "Preço do serviço",
  tip: "Gorjeta (100% para seu Buddy, sem comissão da plataforma)",
  tax: "Imposto",
  total: "Total cobrado agora",
  commission: "Comissão do Portava ({rate} do preço do serviço, descontada dele e não somada ao seu total)",
  buddyReceives: "Seu Buddy recebe (serviço depois da comissão, mais a gorjeta, se houver)",
  refundPolicy: "Reembolso integral se seu Buddy cancelar, se o serviço ficar indisponível, se um relato de segurança for confirmado ou se você cancelar antes do início do serviço. Depois do início, fale com o suporte. As taxas são reembolsadas junto com o pagamento quando há direito a reembolso.",
  paymentSubmitted: "Pagamento enviado. Sua reserva será marcada como paga quando o provedor de pagamento confirmar.",
  bankConfirms: "Seu banco ainda precisa confirmar o pagamento que você iniciou antes, com o cartão que você usou naquele momento. O cartão que você escolheu agora não é usado.",
  refundIssued: "Reembolso emitido. Ele será definitivo quando o provedor de pagamento confirmar.",
  refundIssuedBefore: "Este reembolso já foi emitido.",
  refundAskedBefore: "Este reembolso já foi pedido. Ele será definitivo quando o provedor de pagamento confirmar.",
  pendingCancelled: "O pagamento pendente foi cancelado. Nada foi cobrado de você.",
  pendingCancelledOtherStays: "O pagamento pendente foi cancelado. Ele não foi cobrado. O que já tinha sido pago antes não mudou.",
  stillOpen: "Outra tentativa de pagamento desta reserva ainda está aberta no provedor de pagamento e ainda pode ser concluída. Peça novamente em breve para cancelá-la.",
  nothingToAsk: "Não é preciso pedir mais nada agora.",
};
