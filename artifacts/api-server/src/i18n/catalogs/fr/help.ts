import type { help as en } from "../en/help.js";
import type { Translation } from "../../index.js";

export const help: Translation<typeof en> = {
  stored: "Nous alertons votre organisateur. Seul l’organisateur est prévenu, pas le reste de votre Cercle. Prenez soin de vous.",
  self: "Vous êtes l’organisateur ici, aucune alerte à l’organisateur n’a donc été envoyée. Ouvrez Retour en sécurité ou contactez directement une personne de confiance.",
  no_host: "Aucun organisateur n’est associé ici, aucune alerte n’a donc été envoyée. Ouvrez Retour en sécurité ou contactez directement une personne de confiance.",
  nobody: "Votre demande d’aide est enregistrée, mais nous n’avons pas pu alerter votre organisateur. Veuillez le contacter directement.",
  uncertain: "Votre demande d’aide est enregistrée, mais nous n’avons pas pu confirmer si votre organisateur a été alerté. Veuillez le contacter directement.",
  unreachable: "Votre demande d’aide est enregistrée, mais votre organisateur ne peut pas recevoir d’alertes pour le moment. Veuillez le contacter directement.",
  contactsNotSaved: "Votre minuteur est enregistré. La surveillance n’a pas commencé. Vos contacts de confiance n’ont pas pu être enregistrés. Ils ne seront pas alertés : veuillez les ajouter de nouveau.",
  alertsUncertain: "Nous n’avons pas pu confirmer que tout le monde a été alerté. Contactez directement quelqu’un si vous le pouvez.",
  aTraveler: "Un voyageur",
  areaUnavailable: "position temporairement indisponible",
  areaUnknown: "position inconnue",
  nightlife_plan: "C’est une sortie nocturne",
  late_night_activity: "Cette activité commence tard le soir",
  solo_activity: "Vous y allez en solo",
  location_caution_flag: "Ce secteur fait l’objet d’un avis aux voyageurs",
  location_caution_unknown: "Impossible de vérifier les avis aux voyageurs pour ce secteur",
  new_city: "Vous explorez une nouvelle ville",
};
