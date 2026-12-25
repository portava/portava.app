import type { help as en } from "../en/help.js";
import type { Translation } from "../../index.js";

export const help: Translation<typeof en> = {
  stored: "Estamos avisando o organizador. Só ele é avisado, não o restante do seu Círculo. Cuide-se.",
  self: "Aqui o organizador é você, por isso nenhum alerta foi enviado a um organizador. Abra a Volta segura ou fale diretamente com alguém de confiança.",
  no_host: "Não há nenhum organizador vinculado aqui, por isso nenhum alerta foi enviado a um organizador. Abra a Volta segura ou fale diretamente com alguém de confiança.",
  nobody: "Seu pedido de ajuda foi salvo, mas não foi possível avisar o organizador. Fale diretamente com ele.",
  uncertain: "Seu pedido de ajuda foi salvo, mas não foi possível confirmar se o organizador foi avisado. Fale diretamente com ele.",
  unreachable: "Seu pedido de ajuda foi salvo, mas o organizador não pode receber alertas no momento. Fale diretamente com ele.",
  contactsNotSaved: "Seu temporizador foi salvo. O acompanhamento ainda não começou. Não foi possível salvar seus contatos de confiança. Eles não serão avisados. Adicione-os novamente.",
  alertsUncertain: "Não foi possível confirmar que todos foram avisados. Se puder, fale diretamente com alguém.",
  aTraveler: "Um viajante",
  areaUnavailable: "localização indisponível no momento",
  areaUnknown: "localização desconhecida",
  nightlife_plan: "Este é um plano de vida noturna",
  late_night_activity: "Esta atividade começa tarde da noite",
  solo_activity: "Você vai sem companhia",
  location_caution_flag: "Há um alerta de viagem para esta região",
  location_caution_unknown: "Não foi possível verificar os alertas de viagem para esta região",
  new_city: "Você está explorando uma cidade nova",
};
