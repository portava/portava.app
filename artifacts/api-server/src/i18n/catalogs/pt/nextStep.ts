import type { nextStep as en } from "../en/nextStep.js";
import type { Translation } from "../../index.js";

export const nextStep: Translation<typeof en> = {
  overdue: "Atrasado: {what}",
  decide: "Decidir: {question}",
  meetAt: "Encontro em {place}",
  leaveFor: "Sair para {plan}",
  underWay: "{plan} está acontecendo",
  headBack: "Volte e avise que chegou em casa",
};
