import type { tripInfo as en } from "../en/tripInfo.js";
import type { Translation } from "../../index.js";

export const tripInfo: Translation<typeof en> = {
  straightLine: "Les temps de trajet sont des minimums à vol d’oiseau, pas des trajets mesurés. Un programme indiqué comme réalisable peut ne pas l’être.",
  allRouted: "Les temps de trajet sont des estimations calculées pour l’heure de départ. Un programme indiqué comme réalisable peut quand même être perturbé.",
  someRouted: "Certains temps de trajet sont des estimations calculées ; les autres sont des minimums à vol d’oiseau, pas des trajets mesurés. Un programme indiqué comme réalisable peut ne pas l’être.",
  emergencyNumbers: "Vérifiez les numéros d’urgence sur place à votre arrivée : ils varient selon la région et peuvent changer.",
  entryRules: "Les règles d’entrée et de visa changent sans préavis. Portava affiche des données sélectionnées avec la date de dernière vérification : confirmez toujours auprès de la source officielle du gouvernement avant de voyager.",
  addLanding: "Ajoutez des réservations de vol avec une heure d’atterrissage pour remplir le tableau des arrivées.",
  reviewDraft: "Vérifiez et confirmez pour créer ce voyage.",
  privatePlan: "Programme privé",
  planNotLoaded: "Programme non chargé",
  beforeTrip: "Avant le voyage",
  afterTrip: "Après le voyage",
  tripDay: "Jour {number}",
  madeItTo: "Avez-vous pu y aller : « {plan} » ?",
  madeItToThatPlan: "Avez-vous pu faire ce qui était prévu ?",
  fromSuggestion: "D’après une suggestion : {why}",
  fromIdeas: "Ajouté à partir des idées pour votre temps libre.",
};
