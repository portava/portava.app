import type { planFinding as en } from "../en/planFinding.js";
import type { Translation } from "../../index.js";

export const planFinding: Translation<typeof en> = {
  planOutsideStage: "Este plano está fora das datas da etapa a que pertence.",
  planFarFromStage: "Este plano fica a {km} km do lugar a que a etapa dele está ligada.",
  samePlaceName: { one: "{count} plano se chama “{name}” e aponta para {places} lugares diferentes.", other: "{count} planos se chamam “{name}” e apontam para {places} lugares diferentes." },
};
