import type { passport as en } from "../en/passport.js";
import type { Translation } from "../../index.js";

export const passport: Translation<typeof en> = {
  home: "لا رحلة حاليًا",
  travelingIn: "مسافر · {city}",
  traveling: "مسافر",
  exploring: "يستكشف",
  openToPlans: "مستعد للانضمام",
  atEventIn: "في فعالية · {city}",
  atEvent: "في فعالية",
  withCrew: "مع الطاقم",
  unavailable: "غير متاح",
  noOverlap: "لا قواسم مشتركة بعد",
  someOverlap: "بعض القواسم المشتركة",
  goodOverlap: "توافق جيد في السفر",
  strongOverlap: "توافق قوي في السفر",
  sameCity: "كلاكما في المدينة نفسها",
  freeTonight: "كلاكما متفرغ الليلة",
  mutualFollows: { zero: "لا متابعات مشتركة", one: "متابعة مشتركة واحدة", two: "متابعتان مشتركتان", few: "{count} متابعات مشتركة", many: "{count} متابعة مشتركة", other: "{count} متابعة مشتركة" },
  sharedCities: { zero: "لا مدن مشتركة", one: "مدينة مشتركة واحدة", two: "مدينتان مشتركتان", few: "{count} مدن مشتركة", many: "{count} مدينة مشتركة", other: "{count} مدينة مشتركة" },
  sharedInterests: "اهتمامات مشتركة",
  tripsTogether: { zero: "لا رحلات معًا", one: "رحلة واحدة معًا", two: "رحلتان معًا", few: "{count} رحلات معًا", many: "{count} رحلة معًا", other: "{count} رحلة معًا" },
  sameDestination: "كلاكما متجه إلى المكان نفسه",
  sharedMoments: { zero: "لا لحظات مشتركة", one: "لحظة مشتركة واحدة", two: "لحظتان مشتركتان", few: "{count} لحظات مشتركة", many: "{count} لحظة مشتركة", other: "{count} لحظة مشتركة" },
  days: { zero: "بلا أيام", one: "يوم واحد", two: "يومان", few: "{count} أيام", many: "{count} يومًا", other: "{count} يوم" },
};
