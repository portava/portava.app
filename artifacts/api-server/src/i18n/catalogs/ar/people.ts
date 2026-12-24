import type { people as en } from "../en/people.js";
import type { Translation } from "../../index.js";

export const people: Translation<typeof en> = {
  bothGoingTo: "وجهتكما المشتركة: {place}",
  followsYou: "من متابعيك",
  mutuals: { zero: "لا صلات مشتركة", one: "صلة مشتركة واحدة", two: "صلتان مشتركتان", few: "{count} صلات مشتركة", many: "{count} صلة مشتركة", other: "{count} صلة مشتركة" },
  traveledTogether: "سفر مشترك مؤخرًا",
  sharesYourStyle: "أسلوب سفر يشبه أسلوبك",
};
