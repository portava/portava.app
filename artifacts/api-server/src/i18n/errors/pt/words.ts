import type { Words } from "../translate.js";

/**
 * Words of ours that stand in a refusal as a value: the state of an event, a category, a field. The list has the name
 * of the value in the sentences, and each word as the server writes it. Machine-made, like the sentences.
 * Each state agrees with the thing its sentences are about: a reserva, o evento. What a sentence joins to a verb ("não foi possível
 * carregar {tripPart}") has its article.
 */
export const words: Words = {
  inviteStatus: { accepted: "aceito", declined: "recusado", cancelled: "cancelado", expired: "expirado" },
  requestStatus: { accepted: "aceito", approved: "aprovado", declined: "recusado", cancelled: "cancelado", expired: "expirado" },
  offerStatus: { accepted: "aceita", declined: "recusada", withdrawn: "retirada", expired: "expirada" },
  layoverStatus: { completed: "concluída", cancelled: "cancelada", expired: "encerrada" },
  tripRole: { owner: "responsável pela viagem", co_host: "coorganizador", member: "integrante", viewer: "observador" },
  tripStatus: {
    draft: "rascunho", planning: "em planejamento", upcoming: "próxima", active: "em andamento", completed: "concluída", cancelled: "cancelada", archived: "arquivada",
    finished: "encerrada", "something else": "outro status",
  },
  planStatus: {
    draft: "rascunho", proposed: "proposto", tentative: "provisório", confirmed: "confirmado", in_progress: "em andamento", done: "concluído", moved: "remarcado",
    cancelled: "cancelado", skipped: "pulado", finished: "encerrado", "something else": "outro status",
  },
  routeStatus: { draft: "rascunho", active: "em uso", completed: "concluído", cancelled: "cancelado" },
  eventState: {
    draft: "rascunho", open: "aberto", full: "lotado", waitlist: "com lista de espera", started: "em andamento", completed: "encerrado", cancelled: "cancelado",
    archived: "arquivado",
  },
  bookingStatus: {
    pending: "pendente", requested: "solicitada", confirmed: "confirmada", scheduled: "agendada", in_progress: "em andamento", completed: "concluída",
    completed_pending_traveler_confirmation: "aguardando a confirmação do viajante", cancelled: "cancelada", cancelled_by_traveler: "cancelada pelo viajante",
    cancelled_by_buddy: "cancelada pelo Buddy", declined: "recusada", expired: "expirada", disputed: "em disputa", no_show_pending: "ausência em análise",
  },
  buddyStatus: { draft: "rascunho", pending: "em análise", active: "ativo", paused: "pausado", rejected: "recusado", suspended: "suspenso" },
  storyState: { active: "ativo", expired: "expirado", saved: "salvo", deleted: "excluído", removed: "removido" },
  memoryState: {
    candidate: "rascunho", confirmed: "confirmada", active: "publicada", archived: "arquivada", rejected: "recusada", merged: "mesclada", deleted: "excluída",
    finished: "encerrada",
  },
  postStatus: { published: "publicada", canceled: "cancelada", expired: "expirada" },
  mediaKind: { image: "imagem", video: "vídeo" },
  feed: { for_you: "“Para você”", following: "“Seguindo”" },
  buddyCategory: {
    arrival: "ajuda na chegada", city: "conhecer a cidade", nightlife: "vida noturna", language: "ajuda com o idioma", content: "fotos e vídeos", food: "gastronomia", nature: "natureza",
    culture: "cultura", adventure: "aventura", shopping: "compras", wellness: "bem-estar", other: "outros serviços", layover: "escala", group: "grupo",
  },
  supportCategory: {
    cash_dispute: "disputa sobre o pagamento em dinheiro", refund_request: "pedido de reembolso", buddy_no_show: "o Buddy não apareceu",
    traveler_no_show: "o viajante não apareceu", venue_scam: "golpe em um estabelecimento", off_app_payment: "pagamento fora do app", route_changed: "mudança de rota",
    fake_profile: "perfil falso", other: "outros",
  },
  changeField: { date: "data", start_time: "horário de início", duration_h: "duração", service: "serviço", price_usd: "preço" },
  /** The parts of a trip that are read one by one. */
  tripPart: {
    stages: "as etapas", legs: "os trechos", commitments: "os compromissos fixos", "plan items": "os itens do plano", outcomes: "os resultados", goals: "as metas",
    "decision tasks": "as decisões pendentes", proposals: "as propostas", "proposal votes": "os votos das propostas", risks: "os riscos",
  },
  /** For whom an event is. */
  eventAudience: { circle: "um Círculo", trip: "uma viagem" },
  checkpointStatus: { open: "aberto", met: "concluído", cancelled: "cancelado" },
  flightTime: {
    arrivalLocal: "O horário de chegada", departureLocal: "O horário de partida", boardingLocal: "O horário de embarque",
    newDepartureLocal: "O novo horário de partida", newBoardingLocal: "O novo horário de embarque", estimatedDepartureAt: "O horário de partida estimado",
    estimatedArrivalAt: "O horário de chegada estimado",
  },
  /** What the owner set for a Memory, with the quotation marks the sentence has. */
  memorySettings: {
    "“Do not bring this up again”": "“Não relembrar isto”", "“Don't include in recaps”": "“Deixar fora das retrospectivas”",
    "“Keep private forever”": "“Manter privado para sempre”", "“Don't use for personalization”": "“Manter, mas não personalizar com base nisto”",
  },
  zones: { "{zone} time": "o horário de {zone}", "the time of a place whose time zone we do not know": "o horário de um lugar cujo fuso horário desconhecemos" },
};
