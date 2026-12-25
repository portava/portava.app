import type { people as en } from "../en/people.js";
import type { Translation } from "../../index.js";

export const people: Translation<typeof en> = {
  bothGoingTo: "Vous allez tous les deux ici : {place}",
  followsYou: "Vous suit",
  mutuals: { one: "{count} relation en commun", other: "{count} relations en commun" },
  traveledTogether: "Vous avez voyagé ensemble récemment",
  sharesYourStyle: "Même style de voyage que vous",
};
