import type { people as en } from "../en/people.js";
import type { Translation } from "../../index.js";

export const people: Translation<typeof en> = {
  bothGoingTo: "どちらも{place}に行きます",
  followsYou: "フォローされています",
  mutuals: { other: "共通のつながり{count}人" },
  traveledTogether: "最近一緒に旅行しました",
  sharesYourStyle: "旅のスタイルが同じです",
};
