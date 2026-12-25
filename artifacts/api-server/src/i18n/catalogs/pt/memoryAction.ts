import type { memoryAction as en } from "../en/memoryAction.js";
import type { Translation } from "../../index.js";

export const memoryAction: Translation<typeof en> = {
  saved: "Salvo",
  recordedOn: "Esta lembrança registra que você esteve em {place} em {date}.",
  recorded: "Esta lembrança registra que você esteve em {place}.",
  pastOnly: "da lembrança: um registro do passado, não de agora",
  openNow: "{place} está aberto agora.",
  closedNow: "{place} está fechado agora.",
  checkedVia: "verificado em {at} via {source}",
  noCoordinates: "Este lugar não tem coordenadas guardadas, por isso nenhum registro ao vivo pode ser confirmado como sendo dele, e não é possível dizer se está aberto agora.",
  noLiveRecord: "Nenhum registro ao vivo foi confirmado como sendo deste lugar, ou nenhuma fonte ao vivo respondeu, por isso não é possível dizer se está aberto agora.",
  noHours: "{place}: uma fonte ao vivo respondeu, mas não informou o horário de funcionamento.",
  bothClaims: "São duas informações separadas: uma do passado e uma leitura atual. Nenhuma delas comprova a outra.",
  historicalOnly: "Só do passado. Isto mostra onde você esteve, não como está lá agora. Não havia uma leitura atual, por isso nada é dito sobre a situação de agora.",
  tripsUnread: "Não foi possível carregar suas viagens, por isso o tempo livre não foi verificado.",
  noTripChosen: "Nenhuma viagem foi escolhida, por isso o tempo livre não foi verificado.",
  freeTimeUnread: "Não foi possível verificar o tempo livre nesta viagem.",
  whereItHappened: "Onde esta lembrança aconteceu",
};
