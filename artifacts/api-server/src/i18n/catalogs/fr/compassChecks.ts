import type { compassChecks as en } from "../en/compassChecks.js";
import type { Translation } from "../../index.js";

export const compassChecks: Translation<typeof en> = {
  unknownHours: "Je n’ai pas pu vérifier l’heure d’ouverture ou de fermeture.",
  unknownPrice: "Je n’ai pas pu vérifier le prix d’entrée.",
  freeAdmission: "{name} : l’entrée est indiquée comme gratuite.",
  note: "Note sur les sources :",
  live_claim_without_verified_source: "aucune source n’a été vérifiée en direct pour cette réponse ; considérez donc tout ce qui est dit plus haut sur la situation actuelle comme la dernière information connue, et non comme une information vérifiée à l’instant.",
  wait_time_without_source: "aucun outil n’a fourni de mesure d’attente ou de file pour cette réponse ; tout temps d’attente indiqué plus haut n’est donc pas une mesure.",
  crowd_claim_without_observation: "aucun outil n’a fourni de mesure d’affluence pour cette réponse ; tout ce qui est dit plus haut sur l’affluence actuelle d’un lieu n’est donc pas une mesure.",
  travel_duration_without_route: "aucun outil n’a fourni de trajet ni de temps de parcours pour cette réponse ; toute durée de trajet indiquée plus haut est donc une estimation et non un trajet mesuré.",
  truth_class_not_qualified: "pour au moins un lieu cité plus haut, les éléments disponibles ne sont pas une observation (prévision, déduction, infos contradictoires, données anciennes ou aucune donnée actuelle) ; tout état affirmé plus haut à son sujet est donc à prendre avec cette réserve, même là où la phrase ne la mentionne pas.",
};
