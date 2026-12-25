import type { checkIn as en } from "../en/checkIn.js";
import type { Translation } from "../../index.js";

export const checkIn: Translation<typeof en> = {
  waitlisted: "El evento está completo: te añadimos a la lista de espera",
  alreadyWaitlisted: "Ya estás en la lista de espera",
  reported: "Denuncia enviada",
  closedEvent: "Un evento al que no tienes acceso",
  revealAfterAcceptance: "La ubicación exacta se muestra cuando te acepten",
  revealByHost: "La ubicación exacta se mostrará cuando el organizador la revele",
  exactShared: "Ubicación exacta compartida",
  checkedInLate: "Hiciste check-in (registrado como llegada tarde).",
  checkedIn: "¡Hiciste check-in! 🎉",
  noGeofence: "No hay ninguna zona de check-in configurada",
  not_checked_in: "Sin check-in",
  on_the_way: "En camino",
  nearby: "Cerca",
  arrived: "Llegó",
  late: "Llegó (tarde)",
  no_show: "Ausencia sin aviso",
  left: "Se fue",
  unknown: "Se desconoce",
  notShared: "Todavía no se comparte",
  seenLongAgo: "Última señal hace tiempo",
  justNow: "Ahora mismo",
  minutesAgo: { one: "hace {count} min", other: "hace {count} min" },
  hoursAgo: { one: "hace {count} h", other: "hace {count} h" },
  overADayAgo: "Hace más de un día",
};
