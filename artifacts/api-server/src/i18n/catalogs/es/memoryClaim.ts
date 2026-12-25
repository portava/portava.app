import type { memoryClaim as en } from "../en/memoryClaim.js";
import type { Translation } from "../../index.js";

export const memoryClaim: Translation<typeof en> = {
  placeAndDate: "Registrado: “{title}” — {place}, el {date}.",
  placeOnly: "Registrado: “{title}” — {place}. No consta ninguna fecha.",
  dateOnly: "Registrado: “{title}” — el {date}. No consta ningún lugar.",
  dateHiddenPlace: "Registrado: “{title}” — el {date}. El lugar no se comparte con este usuario.",
  hiddenPlace: "Registrado: “{title}”. No consta ninguna fecha. El lugar no se comparte con este usuario.",
  neither: "Registrado: “{title}”. No consta ningún lugar ni ninguna fecha.",
  untitled: "un recuerdo sin nombre",
};
