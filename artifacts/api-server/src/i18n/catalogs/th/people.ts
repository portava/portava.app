import type { people as en } from "../en/people.js";
import type { Translation } from "../../index.js";

export const people: Translation<typeof en> = {
  bothGoingTo: "กำลังไป {place} ทั้งคู่",
  followsYou: "ติดตามคุณ",
  mutuals: { other: "คนรู้จักร่วมกัน {count} คน" },
  traveledTogether: "เพิ่งเดินทางด้วยกัน",
  sharesYourStyle: "มีสไตล์การเดินทางเหมือนคุณ",
};
