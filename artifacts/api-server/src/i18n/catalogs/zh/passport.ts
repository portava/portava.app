import type { passport as en } from "../en/passport.js";
import type { Translation } from "../../index.js";

export const passport: Translation<typeof en> = {
  home: "未在旅行",
  travelingIn: "旅行中 · {city}",
  traveling: "旅行中",
  exploring: "探索中",
  openToPlans: "欢迎邀约",
  atEventIn: "活动中 · {city}",
  atEvent: "活动中",
  withCrew: "和小队在一起",
  unavailable: "没空",
  noOverlap: "暂无共同点",
  someOverlap: "有一些共同点",
  goodOverlap: "旅行上很合拍",
  strongOverlap: "旅行上非常合拍",
  sameCity: "都在同一座城市",
  freeTonight: "今晚都有空",
  mutualFollows: { other: "{count} 个共同关注" },
  sharedCities: { other: "{count} 座共同的城市" },
  sharedInterests: "共同兴趣",
  tripsTogether: { other: "{count} 次共同旅行" },
  sameDestination: "都要去同一个地方",
  sharedMoments: { other: "{count} 个共享瞬间" },
  days: { other: "{count} 天" },
};
