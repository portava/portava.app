import type { people as en } from "../en/people.js";
import type { Translation } from "../../index.js";

export const people: Translation<typeof en> = {
  bothGoingTo: "둘 다 {place}에 가요",
  followsYou: "회원님을 팔로우해요",
  mutuals: { other: "함께 아는 사람 {count}명" },
  traveledTogether: "최근에 함께 여행했어요",
  sharesYourStyle: "여행 스타일이 비슷해요",
};
