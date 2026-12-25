import type { nextStep as en } from "../en/nextStep.js";
import type { Translation } from "../../index.js";

export const nextStep: Translation<typeof en> = {
  overdue: "En retard : {what}",
  decide: "À décider : {question}",
  meetAt: "Rendez-vous à {place}",
  leaveFor: "C’est l’heure de partir : {plan}",
  underWay: "En cours : {plan}",
  headBack: "Rentrez et prévenez vos proches de votre retour",
};
