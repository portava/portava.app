import type { people as en } from "../en/people.js";
import type { Translation } from "../../index.js";

export const people: Translation<typeof en> = {
  bothGoingTo: "都要去 {place}",
  followsYou: "关注了你",
  mutuals: { other: "{count} 位共同好友" },
  traveledTogether: "近期一起旅行过",
  sharesYourStyle: "与你的旅行风格相同",
};
