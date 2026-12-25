import type { gemCategory as en } from "../en/gemCategory.js";
import type { Translation } from "../../index.js";

export const gemCategory: Translation<typeof en> = {
  food: "음식",
  drink: "음료",
  nature: "자연",
  culture: "문화",
  adventure: "모험",
  nightlife: "나이트라이프",
  wellness: "웰니스",
  local_secret: "현지인만 아는 곳",
  market: "시장",
  viewpoint: "전망대",
  transport: "교통",
  other: "기타",
};
