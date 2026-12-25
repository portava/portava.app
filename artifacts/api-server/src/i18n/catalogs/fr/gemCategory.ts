import type { gemCategory as en } from "../en/gemCategory.js";
import type { Translation } from "../../index.js";

export const gemCategory: Translation<typeof en> = {
  food: "Cuisine",
  drink: "Boissons",
  nature: "Nature",
  culture: "Culture",
  adventure: "Aventure",
  nightlife: "Vie nocturne",
  wellness: "Bien-être",
  local_secret: "Secret local",
  market: "Marché",
  viewpoint: "Point de vue",
  transport: "Transport",
  other: "Autre",
};
