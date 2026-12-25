import type { tripInfo as en } from "../en/tripInfo.js";
import type { Translation } from "../../index.js";

export const tripInfo: Translation<typeof en> = {
  straightLine: "Los tiempos de trayecto son mínimos en línea recta, no rutas medidas. Un horario que aparece como viable puede no serlo.",
  allRouted: "Los tiempos de trayecto son estimaciones por ruta para la hora de salida. Un horario que aparece como viable puede sufrir imprevistos.",
  someRouted: "Algunos tiempos de trayecto son estimaciones por ruta; los demás son mínimos en línea recta, no rutas medidas. Un horario que aparece como viable puede no serlo.",
  emergencyNumbers: "Confirma los números de emergencia al llegar: varían según la región y pueden cambiar.",
  entryRules: "Las normas de entrada y de visado cambian sin previo aviso. Portava muestra datos revisados con la fecha de su última verificación: confírmalos siempre con la fuente oficial del gobierno antes de viajar.",
  addLanding: "Añade reservas de vuelo con hora de aterrizaje para llenar el panel de llegadas.",
  reviewDraft: "Revisa y confirma para crear este viaje.",
  privatePlan: "Plan privado",
  planNotLoaded: "El plan no se cargó",
  beforeTrip: "Antes del viaje",
  afterTrip: "Después del viaje",
  tripDay: "Día {number}",
  madeItTo: "¿Fuiste a “{plan}”?",
  madeItToThatPlan: "¿Fuiste a ese plan?",
  fromSuggestion: "De una sugerencia: {why}",
  fromIdeas: "Añadido desde las ideas para tu tiempo libre.",
};
