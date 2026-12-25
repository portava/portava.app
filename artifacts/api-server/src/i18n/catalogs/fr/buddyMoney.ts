import type { buddyMoney as en } from "../en/buddyMoney.js";
import type { Translation } from "../../index.js";

export const buddyMoney: Translation<typeof en> = {
  nothingCollected: "Aucun paiement n’a été encaissé : le paiement dans l’application n’est pas connecté, tous les totaux encaissés sont donc à 0.",
  someCollected: "Les réservations payées dans l’application indiquent ce qui vous a été crédité, après commission, remboursements et litiges. Les autres réservations, ainsi que les frais affichés, sont des estimations.",
  allEstimates: "Tous les montants sont des estimations.",
  cashNotCharged: "Le solde en espèces est suivi mais n’est pas débité.",
  payoutsNotConnected: "Système de versement non connecté.",
  notPaidOut: "Estimation : versement non effectué",
  credited: "Payé dans l’application : crédité après commission, remboursements et litiges",
  taxNote: "Les documents fiscaux ne sont pas encore disponibles. Veuillez conserver vos propres relevés de revenus pour vos impôts. Un récapitulatif fiscal est prévu dans une prochaine version.",
  service: "Prix de la prestation",
  tip: "Pourboire (100 % pour votre Buddy, sans commission de la plateforme)",
  tax: "Taxe",
  total: "Total débité maintenant",
  commission: "Commission de Portava ({rate} du prix de la prestation, prélevés sur celui-ci et non ajoutés à votre total)",
  buddyReceives: "Votre Buddy reçoit (prestation après commission, plus le pourboire éventuel)",
  refundPolicy: "Remboursement intégral si votre Buddy annule, si la prestation est indisponible, si un signalement de sécurité est retenu ou si vous annulez avant le début de la prestation. Après le début, contactez l’assistance. Les frais sont remboursés avec le paiement lorsqu’un remboursement s’applique.",
  paymentSubmitted: "Paiement envoyé. Votre réservation sera indiquée comme payée quand le prestataire de paiement l’aura confirmé.",
  bankConfirms: "Votre banque doit encore confirmer le paiement que vous avez lancé auparavant, avec la carte utilisée à ce moment-là. Une carte choisie maintenant ne sera pas utilisée.",
  refundIssued: "Remboursement émis. Il est définitif quand le prestataire de paiement le confirme.",
  refundIssuedBefore: "Ce remboursement a déjà été émis.",
  refundAskedBefore: "Ce remboursement a déjà été demandé. Il est définitif quand le prestataire de paiement le confirme.",
  pendingCancelled: "Le paiement en attente a été annulé. Aucun montant ne vous a été débité.",
  pendingCancelledOtherStays: "Le paiement en attente a été annulé. Il n’a pas été débité. Rien n’a changé pour ce qui avait été payé auparavant.",
  stillOpen: "Une autre tentative de paiement pour cette réservation est encore ouverte chez le prestataire de paiement et peut encore aboutir. Refaites la demande dans quelques instants pour la faire annuler.",
  nothingToAsk: "Rien d’autre à demander pour le moment.",
};
