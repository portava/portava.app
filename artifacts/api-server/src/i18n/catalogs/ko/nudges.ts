import type { nudges as en } from "../en/nudges.js";
import type { Translation } from "../../index.js";

export const nudges: Translation<typeof en> = {
  closedReminderTitle: "저장한 이벤트 미리 알림",
  closedReminderBody: "지금은 자세한 내용을 볼 수 없어요.",
  layoverChangedTitle: "경유 중 할 수 있는 일이 바뀌었어요",
  layoverMovedTitle: "경유 가능한 시간이 바뀌었어요",
  layoverVerdict: "공항 밖으로 나갈 수 있는지에 대한 판단이 바뀜",
  layoverReturnState: "돌아가야 하는 시점이 바뀜",
  layoverTier: "경유 등급이 바뀜",
  layoverOptionsLost: { other: "계획한 {count}가지가 더는 맞지 않음" },
  layoverOptionsGained: { other: "새로 맞는 것 {count}가지" },
  layoverUsableTime: { other: "쓸 수 있는 시간 변경: {count}분" },
  layoverDeadline: { other: "돌아가야 하는 시한 변경: {count}분" },
  layoverReasonCodes: "새 이유: {codes}",
};
