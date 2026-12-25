import type { memoryAction as en } from "../en/memoryAction.js";
import type { Translation } from "../../index.js";

export const memoryAction: Translation<typeof en> = {
  saved: "保存済み",
  recordedOn: "この思い出には、{date}に{place}にいたことが記録されています。",
  recorded: "この思い出には、{place}にいたことが記録されています。",
  pastOnly: "思い出から（過去の記録で、現在の情報ではありません）",
  openNow: "{place}は現在営業中です。",
  closedNow: "{place}は現在閉まっています。",
  checkedVia: "{at}に{source}で確認",
  noCoordinates: "この場所には座標が保存されていないため、最新の記録と照合できません。現在営業しているかどうかはわかりません。",
  noLiveRecord: "この場所に該当する最新の記録を確認できなかったか、最新の情報源から応答がなかったため、現在営業しているかどうかはわかりません。",
  noHours: "{place}：最新の情報源から応答がありましたが、営業時間は公開されていませんでした。",
  bothClaims: "2つの別々の情報です。1つは過去のもの、もう1つは現在の状況を新しく確認したものです。どちらも、もう一方の根拠として示さないでください。",
  historicalOnly: "過去の情報のみです。ユーザーが訪れた場所を示すもので、現在の状況を示すものではありません。現在の状況を新しく確認できなかったため、今の状況については何も言えません。",
  tripsUnread: "旅行を読み込めなかったため、空き時間は確認していません。",
  noTripChosen: "旅行が選択されていないため、空き時間は確認していません。",
  freeTimeUnread: "この旅行の空き時間を確認できませんでした。",
  whereItHappened: "この思い出の場所",
};
