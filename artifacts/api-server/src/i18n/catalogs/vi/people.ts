import type { people as en } from "../en/people.js";
import type { Translation } from "../../index.js";

export const people: Translation<typeof en> = {
  bothGoingTo: "Cùng đến {place}",
  followsYou: "Theo dõi bạn",
  mutuals: { other: "{count} kết nối chung" },
  traveledTogether: "Đã đi cùng nhau gần đây",
  sharesYourStyle: "Cùng phong cách du lịch với bạn",
};
