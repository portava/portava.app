import type { planFinding as en } from "../en/planFinding.js";
import type { Translation } from "../../index.js";

export const planFinding: Translation<typeof en> = {
  planOutsideStage: "Este plan está programado fuera de las fechas de la etapa a la que pertenece.",
  planFarFromStage: "Este plan está a {km} km del lugar principal de su etapa.",
  samePlaceName: { one: "Hay {count} plan que se llama “{name}” y apunta a {places} lugares distintos.", other: "Hay {count} planes que se llaman “{name}” y apuntan a {places} lugares distintos." },
};
