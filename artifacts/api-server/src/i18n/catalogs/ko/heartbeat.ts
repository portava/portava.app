import type { heartbeat as en } from "../en/heartbeat.js";
import type { Translation } from "../../index.js";

export const heartbeat: Translation<typeof en> = {
  overlaps: "“{first}” 일정({start}–{end})이 {time}에 시작하는 “{second}” 일정과 겹쳐요.",
  shortGap: "“{first}” 일정은 {end}에 끝나고 “{second}” 일정은 {time}에 시작해요. 간격은 {gap}뿐인데 이동에 약 {min} 걸려요.",
  weatherClash: "{day}의 “{title}” 일정은 야외 계획인데 날씨 예보가 좋지 않아요({weather}, {mm}mm).",
  meetupCancelled: "“{title}” 일정과 연결된 모임이 취소됐어요.",
  cancelled: "“{title}” 일정이 취소됐어요.",
  cancelledNote: "“{title}” 일정이 취소됐어요. {note}.",
  delayed: "“{title}” 교통편이 약 {min} 지연되고 있어요.",
  delayedNote: "“{title}” 교통편이 약 {min} 지연되고 있어요. {note}.",
  mayBeClosed: "“{title}”, 계획한 시간에 문을 닫았을 수 있어요.",
  mayBeClosedNote: "“{title}”, 계획한 시간에 문을 닫았을 수 있어요. {note}.",
  startLater: "{issue} “{title}” 시작을 {min} 늦추는 것을 제안해요.",
  startEarlier: "{issue} 간격이 생기도록 “{title}” 시작을 {min} 앞당기는 것을 제안해요.",
  shiftLater: "{issue} {min} 뒤로 미루는 것을 제안해요.",
  markCancelled: "{issue} 취소됨으로 표시하는 것을 제안해요. 나머지 계획은 모두 그대로예요.",
  markCancelledMoveUp: "{issue} 취소됨으로 표시하고, 빈 시간을 쓸 수 있게 “{title}” 일정을 앞당기는 것을 제안해요. 나머지 계획은 모두 그대로예요.",
  indoorInstead: "{issue} 실내 활동으로 바꾸거나 다른 날을 고려해 보세요.",
  markTentative: "{issue} 영업시간이 확인될 때까지 미확정으로 표시하는 것을 제안해요.",
  rainOn: "{day}에 비",
  rainOnDetail: "{weather}, {mm}mm. 그날 계획은 실내 대안이 필요할 수 있어요.",
  gone: "{title}: 더 이상 없는 항목이에요",
  fixed: "{title}: 고정된 항목이라 자동으로 옮기지 않아요",
  notPermitted: "{title}: 자동 조정 설정에서 허용되지 않았어요",
};
