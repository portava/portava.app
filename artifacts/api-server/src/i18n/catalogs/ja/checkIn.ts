import type { checkIn as en } from "../en/checkIn.js";
import type { Translation } from "../../index.js";

export const checkIn: Translation<typeof en> = {
  waitlisted: "イベントは満員です。キャンセル待ちに登録しました",
  alreadyWaitlisted: "すでにキャンセル待ちに登録済みです",
  reported: "報告を送信しました",
  closedEvent: "閲覧できないイベント",
  revealAfterAcceptance: "正確な待ち合わせ場所は承認後に表示されます",
  revealByHost: "正確な場所は、ホストが公開すると共有されます",
  exactShared: "正確な場所が共有されました",
  checkedInLate: "チェックインしました（遅刻として記録されました）。",
  checkedIn: "チェックインしました！🎉",
  noGeofence: "チェックインエリアが設定されていません",
  not_checked_in: "未チェックイン",
  on_the_way: "移動中",
  nearby: "近くにいます",
  arrived: "到着",
  late: "到着（遅刻）",
  no_show: "無断欠席",
  left: "退出",
  unknown: "不明",
  notShared: "まだ共有されていません",
  seenLongAgo: "しばらく前に確認",
  justNow: "たった今",
  minutesAgo: { other: "{count}分前" },
  hoursAgo: { other: "{count}時間前" },
  overADayAgo: "1日以上前",
};
