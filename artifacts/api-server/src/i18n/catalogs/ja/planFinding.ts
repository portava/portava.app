import type { planFinding as en } from "../en/planFinding.js";
import type { Translation } from "../../index.js";

export const planFinding: Translation<typeof en> = {
  planOutsideStage: "この予定の日程は、所属する区間の期間外です。",
  planFarFromStage: "この予定は、区間の基準となる場所から{km}km離れています。",
  samePlaceName: { other: "「{name}」という予定が{count}件あり、{places}か所の異なる場所を指しています。" },
};
