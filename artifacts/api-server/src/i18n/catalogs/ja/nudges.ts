import type { nudges as en } from "../en/nudges.js";
import type { Translation } from "../../index.js";

export const nudges: Translation<typeof en> = {
  closedReminderTitle: "保存したイベントのリマインダー",
  closedReminderBody: "現在、詳細を表示できません。",
  layoverChangedTitle: "乗り継ぎの選択肢が変わりました",
  layoverMovedTitle: "乗り継ぎの時間が変わりました",
  layoverVerdict: "空港の外に出られるかの判定が変わりました",
  layoverReturnState: "戻るタイミングの状況が変わりました",
  layoverTier: "乗り継ぎの区分が変わりました",
  layoverOptionsLost: { other: "予定していた選択肢{count}件が時間に収まらなくなりました" },
  layoverOptionsGained: { other: "新しい選択肢{count}件が時間に収まります" },
  layoverUsableTime: { other: "使える時間が{count}分変わりました" },
  layoverDeadline: { other: "戻りの期限が{count}分変わりました" },
  layoverReasonCodes: "新しい理由：{codes}",
};
