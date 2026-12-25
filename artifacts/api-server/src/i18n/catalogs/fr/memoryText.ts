import type { memoryText as en } from "../en/memoryText.js";
import type { Translation } from "../../index.js";

export const memoryText: Translation<typeof en> = {
  title: "« {title} »",
  fromDate: "Un souvenir : {date}",
  inPlace: "Un souvenir à {place}",
  place: "à {place}",
  photos: { one: "{count} photo", other: "{count} photos" },
  andPeople: { one: "avec {count} personne", other: "avec {count} personnes" },
  people: { one: "Avec {count} personne", other: "Avec {count} personnes" },
  caption: "Vous avez écrit : « {caption} »",
  nothing: "Ce souvenir n’a pas encore de détails à résumer.",
  aiDisclosure: "Résumés par IA facultatifs. Quand vous en demandez un, Portava envoie quelques informations sur ce seul souvenir à un service d’IA (OpenAI, par l’intégration d’IA de notre hébergeur) pour rédiger un court résumé : votre titre et votre légende exactement comme vous les avez écrits, la date, la ville et le pays tels qu’enregistrés avec le souvenir (moins, ou rien, si vous avez choisi d’en montrer moins sur son lieu), ainsi que le nombre de photos et de personnes identifiées. Les coordonnées sur la carte, les noms des personnes identifiées, les légendes des photos et tout ce que quelqu’un d’autre a écrit ne sont jamais envoyés. Les souvenirs que vous ne voulez plus qu’on vous remontre, que vous gardez privés pour toujours ou que vous n’utilisez pas pour la personnalisation ne sont jamais envoyés. Le brouillon est comparé à ces informations, n’est visible que par vous, et Portava ne l’enregistre pas sauf si vous choisissez de l’utiliser. Vous pouvez désactiver cette option à tout moment.",
  control_DO_NOT_RESURFACE: "« Ne plus me le remontrer »",
  control_DO_NOT_INCLUDE_IN_RECAPS: "« Exclure des récaps »",
  control_KEEP_PRIVATE_FOREVER: "« Garder privé pour toujours »",
  control_RETAIN_BUT_DO_NOT_PERSONALIZE: "« Ne pas utiliser pour la personnalisation »",
  notSent: "Ce souvenir a le réglage {names}, il n’est donc pas envoyé à l’IA. Vous pouvez le changer dans les paramètres du souvenir.",
  returningTo: "Retour : {id}",
  travellingWith: "En voyage avec {id}",
};
