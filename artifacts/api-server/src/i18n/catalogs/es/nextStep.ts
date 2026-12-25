import type { nextStep as en } from "../en/nextStep.js";
import type { Translation } from "../../index.js";

export const nextStep: Translation<typeof en> = {
  overdue: "Atrasado: {what}",
  decide: "Por decidir: {question}",
  meetAt: "Quedamos en {place}",
  leaveFor: "Hora de salir hacia {plan}",
  underWay: "{plan} está en marcha",
  headBack: "Vuelve y avisa de que ya llegaste a casa",
};
