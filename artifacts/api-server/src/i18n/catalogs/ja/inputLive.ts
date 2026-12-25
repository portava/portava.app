import type { inputLive as en } from "../en/inputLive.js";
import type { Translation } from "../../index.js";

export const inputLive: Translation<typeof en> = {
  pickingUp: "人が増え始めています",
  gettingBusier: "混み始めています",
  atBusiest: "混雑のピークです",
  steady: "変わらず安定しています",
  windingDown: "落ち着いてきています",
  thinningOut: "人が減ってきています",
  movingOn: "人がほかへ移っています",
  veryQuiet: "今はとても空いています",
  quiet: "今は空いています",
  moderate: "ほどほどの混み具合です",
  busy: "今は混んでいます",
  packed: "今は大混雑しています",
  confirmed: "最近確認済み",
  justNow: "たった今更新",
  minutesAgo: "{minutes}前に更新",
  hoursAgo: "{hours}前に更新",
  daysAgo: "{days}前に更新",
};
