import type { memoryClaim as en } from "../en/memoryClaim.js";
import type { Translation } from "../../index.js";

export const memoryClaim: Translation<typeof en> = {
  placeAndDate: "記録：「{title}」（{place}、{date}）。",
  placeOnly: "記録：「{title}」（{place}）。日付は記録されていません。",
  dateOnly: "記録：「{title}」（{date}）。場所は記録されていません。",
  dateHiddenPlace: "記録：「{title}」（{date}）。場所はこのユーザーに共有されていません。",
  hiddenPlace: "記録：「{title}」。日付は記録されていません。場所はこのユーザーに共有されていません。",
  neither: "記録：「{title}」。場所も日付も記録されていません。",
  untitled: "名前のない思い出",
};
