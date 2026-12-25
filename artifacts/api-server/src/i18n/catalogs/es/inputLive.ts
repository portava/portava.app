import type { inputLive as en } from "../en/inputLive.js";
import type { Translation } from "../../index.js";

export const inputLive: Translation<typeof en> = {
  pickingUp: "Empieza a llenarse",
  gettingBusier: "Cada vez hay más gente",
  atBusiest: "En su momento de más gente",
  steady: "Se mantiene estable",
  windingDown: "Cada vez hay menos gente",
  thinningOut: "Se va vaciando",
  movingOn: "La gente se va a otro sitio",
  veryQuiet: "Muy tranquilo ahora mismo",
  quiet: "Tranquilo ahora mismo",
  moderate: "Moderadamente concurrido",
  busy: "Concurrido ahora mismo",
  packed: "Abarrotado ahora mismo",
  confirmed: "Confirmado hace poco",
  justNow: "Actualizado ahora mismo",
  minutesAgo: "Actualizado hace {minutes}",
  hoursAgo: "Actualizado hace {hours}",
  daysAgo: "Actualizado hace {days}",
};
