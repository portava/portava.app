import type { nudges as en } from "../en/nudges.js";
import type { Translation } from "../../index.js";

export const nudges: Translation<typeof en> = {
  closedReminderTitle: "Lembrete sobre um evento salvo",
  closedReminderBody: "Os detalhes não estão disponíveis no momento.",
  layoverChangedTitle: "As opções da sua escala mudaram",
  layoverMovedTitle: "O tempo da sua escala mudou",
  layoverVerdict: "a avaliação sobre sair do aeroporto mudou",
  layoverReturnState: "a situação da volta mudou",
  layoverTier: "a categoria da escala mudou",
  layoverOptionsLost: { one: "{count} opção planejada não cabe mais", other: "{count} opções planejadas não cabem mais" },
  layoverOptionsGained: { one: "{count} nova opção cabe", other: "{count} novas opções cabem" },
  layoverUsableTime: { one: "o tempo disponível mudou em {count} min", other: "o tempo disponível mudou em {count} min" },
  layoverDeadline: { one: "o prazo para voltar mudou em {count} min", other: "o prazo para voltar mudou em {count} min" },
  layoverReasonCodes: "novo(s) motivo(s): {codes}",
};
