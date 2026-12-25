import type { help as en } from "../en/help.js";
import type { Translation } from "../../index.js";

export const help: Translation<typeof en> = {
  stored: "Estamos avisando a quien organiza. Solo se avisa a esa persona, no al resto de tu Círculo. Cuídate.",
  self: "Aquí organizas tú, así que no se envió ninguna alerta. Abre Regreso seguro o contacta directamente con alguien de confianza.",
  no_host: "Aquí no hay ningún organizador vinculado, así que no se envió ninguna alerta. Abre Regreso seguro o contacta directamente con alguien de confianza.",
  nobody: "Tu solicitud de ayuda se guardó, pero no pudimos avisar a quien organiza. Contacta directamente con esa persona.",
  uncertain: "Tu solicitud de ayuda se guardó, pero no pudimos confirmar si se avisó a quien organiza. Contacta directamente con esa persona.",
  unreachable: "Tu solicitud de ayuda se guardó, pero quien organiza no puede recibir alertas en este momento. Contacta directamente con esa persona.",
  contactsNotSaved: "Tu temporizador se guardó. La vigilancia no ha empezado. No pudimos guardar tus contactos de confianza. No recibirán ninguna alerta: vuelve a añadirlos.",
  alertsUncertain: "No pudimos confirmar que se avisara a todos. Si puedes, contacta directamente con alguien.",
  aTraveler: "Un viajero",
  areaUnavailable: "ubicación no disponible temporalmente",
  areaUnknown: "ubicación desconocida",
  nightlife_plan: "Es un plan de vida nocturna",
  late_night_activity: "Esta actividad empieza tarde por la noche",
  solo_activity: "Vas por tu cuenta",
  location_caution_flag: "Esta zona tiene una advertencia de viaje",
  location_caution_unknown: "No pudimos comprobar las advertencias de viaje de esta zona",
  new_city: "Estás explorando una ciudad nueva",
};
