import type { passport as en } from "../en/passport.js";
import type { Translation } from "../../index.js";

export const passport: Translation<typeof en> = {
  home: "旅行中ではありません",
  travelingIn: "旅行中 · {city}",
  traveling: "旅行中",
  exploring: "探索中",
  openToPlans: "予定の誘い歓迎",
  atEventIn: "イベントに参加中 · {city}",
  atEvent: "イベントに参加中",
  withCrew: "旅行メンバーと一緒",
  unavailable: "空いていません",
  noOverlap: "共通点はまだありません",
  someOverlap: "共通点あり",
  goodOverlap: "旅の共通点が多い",
  strongOverlap: "旅の共通点がとても多い",
  sameCity: "同じ都市にいます",
  freeTonight: "どちらも今夜空いています",
  mutualFollows: { other: "共通のフォロー{count}人" },
  sharedCities: { other: "共通の都市{count}か所" },
  sharedInterests: "共通の興味",
  tripsTogether: { other: "一緒の旅行{count}回" },
  sameDestination: "同じ場所に向かっています",
  sharedMoments: { other: "共有の瞬間{count}件" },
  days: { other: "{count}日" },
};
