import type { passport as en } from "../en/passport.js";
import type { Translation } from "../../index.js";

export const passport: Translation<typeof en> = {
  home: "여행 중 아님",
  travelingIn: "여행 중 · {city}",
  traveling: "여행 중",
  exploring: "둘러보는 중",
  openToPlans: "약속 환영",
  atEventIn: "이벤트 참석 중 · {city}",
  atEvent: "이벤트 참석 중",
  withCrew: "크루와 함께",
  unavailable: "시간 없음",
  noOverlap: "아직 공통점 없음",
  someOverlap: "공통점 조금 있음",
  goodOverlap: "공통점 많음",
  strongOverlap: "공통점 아주 많음",
  sameCity: "둘 다 같은 도시에 있음",
  freeTonight: "둘 다 오늘 밤 시간 있음",
  mutualFollows: { other: "함께 팔로우하는 사람 {count}명" },
  sharedCities: { other: "공통 도시 {count}곳" },
  sharedInterests: "공통 관심사",
  tripsTogether: { other: "함께한 여행 {count}번" },
  sameDestination: "둘 다 같은 곳으로 가는 중",
  sharedMoments: { other: "함께한 순간 {count}개" },
  days: { other: "{count}일" },
};
