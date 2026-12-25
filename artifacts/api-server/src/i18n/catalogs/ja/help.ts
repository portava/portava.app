import type { help as en } from "../en/help.js";
import type { Translation } from "../../index.js";

export const help: Translation<typeof en> = {
  stored: "ホストに知らせています。通知されるのはホストだけで、サークルのほかのメンバーには通知されません。安全にお気をつけください。",
  self: "ここではご自身がホストのため、ホストへのアラートは送信されていません。安全帰宅を開くか、信頼できる人に直接連絡してください。",
  no_host: "ここにはホストが登録されていないため、ホストへのアラートは送信されていません。安全帰宅を開くか、信頼できる人に直接連絡してください。",
  nobody: "助けを求めるリクエストは保存されましたが、ホストに知らせることができませんでした。ホストに直接連絡してください。",
  uncertain: "助けを求めるリクエストは保存されましたが、ホストに通知が届いたか確認できませんでした。ホストに直接連絡してください。",
  unreachable: "助けを求めるリクエストは保存されましたが、ホストは現在アラートを受け取れません。ホストに直接連絡してください。",
  contactsNotSaved: "タイマーは保存されました。見守りはまだ始まっていません。信頼できる連絡先を保存できなかったため、この連絡先にアラートは届きません。もう一度追加してください。",
  alertsUncertain: "全員にアラートが届いたか確認できませんでした。できれば誰かに直接連絡してください。",
  aTraveler: "旅行者",
  areaUnavailable: "位置情報は一時的に利用できません",
  areaUnknown: "位置は不明です",
  nightlife_plan: "ナイトライフの予定",
  late_night_activity: "深夜に始まる予定",
  solo_activity: "一人での行動",
  location_caution_flag: "渡航に関する注意情報が出ているエリア",
  location_caution_unknown: "渡航に関する注意情報を確認できなかったエリア",
  new_city: "初めて訪れる都市",
};
