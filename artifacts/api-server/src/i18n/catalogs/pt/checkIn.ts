import type { checkIn as en } from "../en/checkIn.js";
import type { Translation } from "../../index.js";

export const checkIn: Translation<typeof en> = {
  waitlisted: "O evento está lotado. Você entrou na lista de espera",
  alreadyWaitlisted: "Você já está na lista de espera",
  reported: "Denúncia enviada",
  closedEvent: "Um evento que não está aberto para você",
  revealAfterAcceptance: "O local exato do encontro aparece depois da aprovação",
  revealByHost: "A localização exata será compartilhada quando o organizador a revelar",
  exactShared: "Localização exata compartilhada",
  checkedInLate: "Você fez check-in (chegada com atraso registrada).",
  checkedIn: "Você fez check-in! 🎉",
  noGeofence: "Nenhuma área de check-in configurada",
  not_checked_in: "Sem check-in",
  on_the_way: "A caminho",
  nearby: "Por perto",
  arrived: "Chegou",
  late: "Chegou (com atraso)",
  no_show: "Ausência sem aviso",
  left: "Saiu",
  unknown: "Desconhecido",
  notShared: "Ainda não compartilhou",
  seenLongAgo: "Visto por último há algum tempo",
  justNow: "Agora mesmo",
  minutesAgo: { one: "há {count} min", other: "há {count} min" },
  hoursAgo: { one: "há {count} h", other: "há {count} h" },
  overADayAgo: "Há mais de um dia",
};
