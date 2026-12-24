import type { memoryClaim as en } from "../en/memoryClaim.js";
import type { Translation } from "../../index.js";

export const memoryClaim: Translation<typeof en> = {
  placeAndDate: "مُسجَّل: \"{title}\" — {place}، بتاريخ {date}.",
  placeOnly: "مُسجَّل: \"{title}\" — {place}. لا يوجد تاريخ مسجّل.",
  dateOnly: "مُسجَّل: \"{title}\" — بتاريخ {date}. لا يوجد مكان مسجّل.",
  dateHiddenPlace: "مُسجَّل: \"{title}\" — بتاريخ {date}. لم تتم مشاركة المكان معك.",
  hiddenPlace: "مُسجَّل: \"{title}\". لا يوجد تاريخ مسجّل. لم تتم مشاركة المكان معك.",
  neither: "مُسجَّل: \"{title}\". لا يوجد مكان أو تاريخ مسجّل.",
  untitled: "ذكرى بلا اسم",
};
