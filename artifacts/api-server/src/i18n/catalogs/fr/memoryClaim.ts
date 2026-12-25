import type { memoryClaim as en } from "../en/memoryClaim.js";
import type { Translation } from "../../index.js";

export const memoryClaim: Translation<typeof en> = {
  placeAndDate: "Enregistré : « {title} », {place}, {date}.",
  placeOnly: "Enregistré : « {title} », {place}. Aucune date n’est enregistrée.",
  dateOnly: "Enregistré : « {title} », {date}. Aucun lieu n’est enregistré.",
  dateHiddenPlace: "Enregistré : « {title} », {date}. Son lieu n’est pas partagé avec cet utilisateur.",
  hiddenPlace: "Enregistré : « {title} ». Aucune date n’est enregistrée. Son lieu n’est pas partagé avec cet utilisateur.",
  neither: "Enregistré : « {title} ». Ni lieu ni date ne sont enregistrés.",
  untitled: "un souvenir sans nom",
};
