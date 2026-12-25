import type { Words } from "../translate.js";

/**
 * Words of ours that stand in a refusal as a value: the state of an event, a category, a field. The list has the name
 * of the value in the sentences, and each word as the server writes it. Machine-made, like the sentences.
 * Each state agrees with the thing its sentences are about: la reserva, el viaje. What a sentence joins to a verb ("no se pudieron leer
 * {tripPart}") has its article.
 */
export const words: Words = {
  inviteStatus: { accepted: "aceptada", declined: "rechazada", cancelled: "cancelada", expired: "caducada" },
  requestStatus: { accepted: "aceptada", approved: "aprobada", declined: "rechazada", cancelled: "cancelada", expired: "caducada" },
  offerStatus: { accepted: "aceptada", declined: "rechazada", withdrawn: "retirada", expired: "caducada" },
  layoverStatus: { completed: "completada", cancelled: "cancelada", expired: "finalizada" },
  tripRole: { owner: "responsable del viaje", co_host: "coorganizador", member: "miembro", viewer: "observador" },
  tripStatus: {
    draft: "borrador", planning: "en preparación", upcoming: "próximo", active: "en curso", completed: "completado", cancelled: "cancelado", archived: "archivado",
    finished: "finalizado", "something else": "otro estado",
  },
  planStatus: {
    draft: "borrador", proposed: "propuesto", tentative: "provisional", confirmed: "confirmado", in_progress: "en curso", done: "hecho", moved: "reprogramado",
    cancelled: "cancelado", skipped: "omitido", finished: "finalizado", "something else": "otro estado",
  },
  routeStatus: { draft: "borrador", active: "en uso", completed: "completado", cancelled: "cancelado" },
  eventState: {
    draft: "borrador", open: "abierto", full: "completo", waitlist: "con lista de espera", started: "en curso", completed: "finalizado", cancelled: "cancelado",
    archived: "archivado",
  },
  bookingStatus: {
    pending: "pendiente", requested: "solicitada", confirmed: "confirmada", scheduled: "programada", in_progress: "en curso", completed: "completada",
    completed_pending_traveler_confirmation: "a la espera de que el viajero confirme", cancelled: "cancelada", cancelled_by_traveler: "cancelada por el viajero",
    cancelled_by_buddy: "cancelada por el Buddy", declined: "rechazada", expired: "caducada", disputed: "en disputa", no_show_pending: "ausencia en revisión",
  },
  buddyStatus: { draft: "borrador", pending: "en revisión", active: "activo", paused: "en pausa", rejected: "rechazado", suspended: "suspendido" },
  storyState: { active: "activa", expired: "caducada", saved: "guardada", deleted: "eliminada", removed: "retirada" },
  memoryState: {
    candidate: "borrador", confirmed: "confirmado", active: "publicado", archived: "archivado", rejected: "rechazado", merged: "combinado", deleted: "eliminado",
    finished: "finalizado",
  },
  postStatus: { published: "publicada", canceled: "cancelada", expired: "caducada" },
  mediaKind: { image: "imagen", video: "video" },
  feed: { for_you: "“Para ti”", following: "“Siguiendo”" },
  buddyCategory: {
    arrival: "apoyo al llegar", city: "ciudad", nightlife: "vida nocturna", language: "ayuda con el idioma", content: "contenido y fotos", food: "gastronomía", nature: "naturaleza",
    culture: "cultura", adventure: "aventura", shopping: "compras", wellness: "bienestar", other: "otros", layover: "escala", group: "grupo",
  },
  supportCategory: {
    cash_dispute: "desacuerdo por el efectivo", refund_request: "solicitud de reembolso", buddy_no_show: "el Buddy no se presentó",
    traveler_no_show: "el viajero no se presentó", venue_scam: "estafa en un local", off_app_payment: "pago fuera de la app", route_changed: "cambio de ruta",
    fake_profile: "perfil falso", other: "otros",
  },
  changeField: { date: "fecha", start_time: "hora de inicio", duration_h: "duración", service: "servicio", price_usd: "precio" },
  /** The parts of a trip that are read one by one. */
  tripPart: {
    stages: "las etapas", legs: "los tramos", commitments: "los compromisos fijos", "plan items": "los elementos del plan", outcomes: "los resultados",
    goals: "los objetivos", "decision tasks": "las decisiones pendientes", proposals: "las propuestas", "proposal votes": "los votos de las propuestas",
    risks: "los riesgos",
  },
  /** For whom an event is. */
  eventAudience: { circle: "un Círculo", trip: "un viaje" },
  checkpointStatus: { open: "abierto", met: "completado", cancelled: "cancelado" },
  flightTime: {
    arrivalLocal: "La hora de llegada", departureLocal: "La hora de salida", boardingLocal: "La hora de embarque", newDepartureLocal: "La nueva hora de salida",
    newBoardingLocal: "La nueva hora de embarque", estimatedDepartureAt: "La hora de salida estimada", estimatedArrivalAt: "La hora de llegada estimada",
  },
  /** What the owner set for a Memory, with the quotation marks the sentence has. */
  memorySettings: {
    "“Do not bring this up again”": "“No volver a mostrar”", "“Don't include in recaps”": "“No incluir en resúmenes”",
    "“Keep private forever”": "“Mantener privado para siempre”", "“Don't use for personalization”": "“No usar para personalizar”",
  },
  zones: { "{zone} time": "la hora de {zone}", "the time of a place whose time zone we do not know": "la hora de un lugar cuya zona horaria desconocemos" },
};
