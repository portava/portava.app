import type { inputPaste as en } from "../en/inputPaste.js";
import type { Translation } from "../../index.js";

export const inputPaste: Translation<typeof en> = {
  coordinates: "貼り付けた座標",
  mapLink: "地図のリンク",
  line: "貼り付けた行",
  eventLink: "イベントのリンク",
  shortMapLink: "短縮された地図のリンク",
  link: "リンク",
  flight: "フライト情報",
  hotel: "ホテルの予約",
  event: "イベント：{title}",
  shortLinkUnread: "短縮された地図のリンクは読み取れません。リンクを開き、ブラウザから完全なアドレスをコピーしてください。",
  otherLinkUnread: "このリンクは、読み取れる地図（Googleマップ、Appleマップ、OpenStreetMap）のものではありません。",
  flightNotPlace: "フライト情報は場所として追加できません。代わりに目的地の都市を追加してください。",
  bookingWithoutPlace: "この予約から施設の名前や住所を見つけられませんでした。",
  noAnswer: "場所の検索から応答がなかったため、確認できませんでした。",
  lookupFailed: "場所の検索に失敗したため、確認できませんでした。",
  pointUnnamed: "場所の検索から応答がなかったため、この地点の名前を確認できませんでした。",
  unchecked: "これは確認できませんでした。",
  eventUnchecked: "このイベントのリンクを確認できませんでした。",
};
