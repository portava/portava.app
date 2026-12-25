import type { Words } from "../translate.js";

/**
 * Words of ours that stand in a refusal as a value: the state of an event, a category, a field. The list has the name
 * of the value in the sentences, and each word as the server writes it. Machine-made, like the sentences.
 * Each state agrees with the thing its sentences are about: la réservation, le voyage. What a sentence joins to a verb ("Impossible
 * de lire {tripPart}") has its article.
 */
export const words: Words = {
  inviteStatus: { accepted: "acceptée", declined: "refusée", cancelled: "annulée", expired: "expirée" },
  requestStatus: { accepted: "acceptée", approved: "approuvée", declined: "refusée", cancelled: "annulée", expired: "expirée" },
  offerStatus: { accepted: "acceptée", declined: "refusée", withdrawn: "retirée", expired: "expirée" },
  layoverStatus: { completed: "terminée", cancelled: "annulée", expired: "clôturée" },
  tripRole: { owner: "responsable du voyage", co_host: "coorganisateur", member: "membre", viewer: "observateur" },
  tripStatus: {
    draft: "brouillon", planning: "en préparation", upcoming: "à venir", active: "en cours", completed: "terminé", cancelled: "annulé", archived: "archivé",
    finished: "clôturé", "something else": "autre statut",
  },
  planStatus: {
    draft: "brouillon", proposed: "proposé", tentative: "provisoire", confirmed: "confirmé", in_progress: "en cours", done: "fait", moved: "déplacé",
    cancelled: "annulé", skipped: "ignoré", finished: "clôturé", "something else": "autre statut",
  },
  routeStatus: { draft: "brouillon", active: "en cours d’utilisation", completed: "terminé", cancelled: "annulé" },
  eventState: {
    draft: "brouillon", open: "ouvert", full: "complet", waitlist: "avec liste d’attente", started: "en cours", completed: "terminé", cancelled: "annulé",
    archived: "archivé",
  },
  bookingStatus: {
    pending: "en attente", requested: "demandée", confirmed: "confirmée", scheduled: "planifiée", in_progress: "en cours", completed: "terminée",
    completed_pending_traveler_confirmation: "en attente de confirmation du voyageur", cancelled: "annulée", cancelled_by_traveler: "annulée par le voyageur",
    cancelled_by_buddy: "annulée par le Buddy", declined: "refusée", expired: "expirée", disputed: "en litige", no_show_pending: "absence non signalée en cours d’examen",
  },
  buddyStatus: { draft: "brouillon", pending: "en cours d’examen", active: "actif", paused: "en pause", rejected: "refusé", suspended: "suspendu" },
  storyState: { active: "en ligne", expired: "expirée", saved: "enregistrée", deleted: "supprimée", removed: "retirée" },
  memoryState: {
    candidate: "brouillon", confirmed: "confirmé", active: "publié", archived: "archivé", rejected: "refusé", merged: "fusionné", deleted: "supprimé",
    finished: "clôturé",
  },
  postStatus: { published: "publiée", canceled: "annulée", expired: "expirée" },
  mediaKind: { image: "image", video: "vidéo" },
  feed: { for_you: "« Pour vous »", following: "« Suivis »" },
  buddyCategory: {
    arrival: "aide à l’arrivée", city: "découverte de la ville", nightlife: "vie nocturne", language: "aide linguistique", content: "contenu et photo", food: "cuisine", nature: "nature",
    culture: "culture", adventure: "aventure", shopping: "shopping", wellness: "bien-être", other: "autres services", layover: "escale", group: "groupe",
  },
  supportCategory: {
    cash_dispute: "désaccord sur les espèces", refund_request: "demande de remboursement", buddy_no_show: "absence non signalée du Buddy", traveler_no_show: "absence non signalée du voyageur",
    venue_scam: "arnaque dans un établissement", off_app_payment: "paiement hors de l’application", route_changed: "changement de trajet", fake_profile: "faux profil",
    other: "autre",
  },
  changeField: { date: "date", start_time: "heure de début", duration_h: "durée", service: "service", price_usd: "prix" },
  /** The parts of a trip that are read one by one. */
  tripPart: {
    stages: "les étapes", legs: "les trajets", commitments: "les engagements fixes", "plan items": "les éléments du programme", outcomes: "les résultats",
    goals: "les objectifs", "decision tasks": "les décisions à prendre", proposals: "les propositions", "proposal votes": "les votes sur les propositions",
    risks: "les risques",
  },
  /** For whom an event is. */
  eventAudience: { circle: "un Cercle", trip: "un voyage" },
  checkpointStatus: { open: "ouvert", met: "terminé", cancelled: "annulé" },
  flightTime: {
    arrivalLocal: "L’heure d’arrivée", departureLocal: "L’heure de départ", boardingLocal: "L’heure d’embarquement", newDepartureLocal: "La nouvelle heure de départ",
    newBoardingLocal: "La nouvelle heure d’embarquement", estimatedDepartureAt: "L’heure de départ estimée", estimatedArrivalAt: "L’heure d’arrivée estimée",
  },
  /** What the owner set for a Memory, with the quotation marks the sentence has. */
  memorySettings: {
    "“Do not bring this up again”": "« Ne plus me le remontrer »", "“Don't include in recaps”": "« Exclure des récaps »",
    "“Keep private forever”": "« Garder privé pour toujours »", "“Don't use for personalization”": "« Ne pas utiliser pour la personnalisation »",
  },
  zones: { "{zone} time": "l’heure du fuseau {zone}", "the time of a place whose time zone we do not know": "l’heure d’un lieu dont nous ignorons le fuseau horaire" },
};
