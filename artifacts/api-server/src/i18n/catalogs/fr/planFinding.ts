import type { planFinding as en } from "../en/planFinding.js";
import type { Translation } from "../../index.js";

export const planFinding: Translation<typeof en> = {
  planOutsideStage: "Cet élément est prévu en dehors des dates de son étape.",
  planFarFromStage: "Cet élément est à {km} km du lieu principal de son étape.",
  samePlaceName: { one: "{count} élément s’appelle « {name} » et renvoie à {places} lieux différents.", other: "{count} éléments s’appellent « {name} » et renvoient à {places} lieux différents." },
};
