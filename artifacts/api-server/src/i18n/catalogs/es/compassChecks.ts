import type { compassChecks as en } from "../en/compassChecks.js";
import type { Translation } from "../../index.js";

export const compassChecks: Translation<typeof en> = {
  unknownHours: "No pude verificar la hora de apertura o de cierre.",
  unknownPrice: "No pude verificar el precio de la entrada.",
  freeAdmission: "{name} figura con entrada gratuita.",
  note: "Nota sobre la fiabilidad:",
  live_claim_without_verified_source: "en esta respuesta no se consultó ninguna fuente en vivo, así que lo que se dice arriba sobre la situación actual es lo último que se sabe, no algo comprobado ahora mismo.",
  wait_time_without_source: "ninguna herramienta devolvió datos de espera o de cola en esta respuesta, así que los tiempos de espera de arriba no son mediciones.",
  crowd_claim_without_observation: "ninguna herramienta devolvió datos de afluencia en esta respuesta, así que lo que se dice arriba sobre cuánta gente hay ahora en un lugar no es una medición.",
  travel_duration_without_route: "ninguna herramienta devolvió una ruta o un tiempo de viaje en esta respuesta, así que los tiempos de trayecto de arriba son estimaciones, no una ruta medida.",
  truth_class_not_qualified: "los datos sobre al menos uno de los lugares de arriba no son una observación (son una predicción, una deducción, informes contradictorios, datos antiguos o falta de datos actuales), así que lo que se afirma arriba sobre su estado lleva esa salvedad, aunque la frase no lo diga.",
};
