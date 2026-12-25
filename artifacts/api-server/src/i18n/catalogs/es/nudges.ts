import type { nudges as en } from "../en/nudges.js";
import type { Translation } from "../../index.js";

export const nudges: Translation<typeof en> = {
  closedReminderTitle: "Recordatorio de un evento guardado",
  closedReminderBody: "Los detalles no están disponibles en este momento.",
  layoverChangedTitle: "Cambiaron las opciones de tu escala",
  layoverMovedTitle: "Cambió el horario de tu escala",
  layoverVerdict: "cambió la valoración sobre salir del aeropuerto",
  layoverReturnState: "cambió la situación del regreso",
  layoverTier: "cambió la categoría de la escala",
  layoverOptionsLost: { one: "{count} opción planeada ya no encaja", other: "{count} opciones planeadas ya no encajan" },
  layoverOptionsGained: { one: "{count} opción nueva encaja", other: "{count} opciones nuevas encajan" },
  layoverUsableTime: { one: "el tiempo útil cambió en {count} min", other: "el tiempo útil cambió en {count} min" },
  layoverDeadline: { one: "la hora límite de regreso cambió en {count} min", other: "la hora límite de regreso cambió en {count} min" },
  layoverReasonCodes: "motivos nuevos: {codes}",
};
