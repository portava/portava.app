import type { tripInfo as en } from "../en/tripInfo.js";
import type { Translation } from "../../index.js";

export const tripInfo: Translation<typeof en> = {
  straightLine: "移動時間は直線距離による最低限の目安で、計測したルートではありません。可能と表示された予定でも、実際には難しい場合があります。",
  allRouted: "移動時間は出発時刻に合わせたルートの推定です。可能と表示された予定でも、乱れが生じる場合があります。",
  someRouted: "移動時間の一部はルートの推定で、残りは直線距離による最低限の目安です。計測したルートではありません。可能と表示された予定でも、実際には難しい場合があります。",
  emergencyNumbers: "緊急通報の番号は到着時に現地で確認してください。地域によって異なり、変わることがあります。",
  entryRules: "入国とビザの規則は予告なく変わります。Portavaでは、最終確認日を付けて整理した情報を表示しています。旅行の前に、必ず政府の公式情報で確認してください。",
  addLanding: "着陸時刻のあるフライトの予約を追加すると、到着ボードに表示されます。",
  reviewDraft: "内容を確認し、確定するとこの旅行が作成されます。",
  privatePlan: "非公開の予定",
  planNotLoaded: "予定を読み込めていません",
  beforeTrip: "旅行前",
  afterTrip: "旅行後",
  tripDay: "{number}日目",
  madeItTo: "「{plan}」には行けましたか？",
  madeItToThatPlan: "その予定には行けましたか？",
  fromSuggestion: "提案から追加：{why}",
  fromIdeas: "空き時間のアイデアから追加しました。",
};
