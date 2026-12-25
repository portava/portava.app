import type { memoryClaim as en } from "../en/memoryClaim.js";
import type { Translation } from "../../index.js";

export const memoryClaim: Translation<typeof en> = {
  placeAndDate: "Registrado: “{title}” — {place}, em {date}.",
  placeOnly: "Registrado: “{title}” — {place}. Nenhuma data registrada.",
  dateOnly: "Registrado: “{title}” — em {date}. Nenhum lugar registrado.",
  dateHiddenPlace: "Registrado: “{title}” — em {date}. O lugar não é compartilhado com este usuário.",
  hiddenPlace: "Registrado: “{title}”. Nenhuma data registrada. O lugar não é compartilhado com este usuário.",
  neither: "Registrado: “{title}”. Nenhum lugar e nenhuma data registrados.",
  untitled: "uma lembrança sem nome",
};
