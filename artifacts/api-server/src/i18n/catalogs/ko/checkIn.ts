import type { checkIn as en } from "../en/checkIn.js";
import type { Translation } from "../../index.js";

export const checkIn: Translation<typeof en> = {
  waitlisted: "이벤트 정원이 찼어요. 대기 명단에 추가했어요",
  alreadyWaitlisted: "이미 대기 명단에 있어요",
  reported: "신고를 접수했어요",
  closedEvent: "볼 수 없는 이벤트",
  revealAfterAcceptance: "만나는 곳의 정확한 위치는 수락된 뒤 공개돼요",
  revealByHost: "호스트가 공개하면 정확한 위치가 공유돼요",
  exactShared: "정확한 위치 공유됨",
  checkedInLate: "체크인했어요 (지각으로 기록됐어요).",
  checkedIn: "체크인했어요! 🎉",
  noGeofence: "체크인 구역이 설정되지 않았어요",
  not_checked_in: "체크인 안 함",
  on_the_way: "가는 중",
  nearby: "근처에 있음",
  arrived: "도착함",
  late: "도착함(지각)",
  no_show: "노쇼",
  left: "떠남",
  unknown: "알 수 없음",
  notShared: "아직 공유 안 함",
  seenLongAgo: "마지막으로 확인된 지 꽤 됐어요",
  justNow: "방금",
  minutesAgo: { other: "{count}분 전" },
  hoursAgo: { other: "{count}시간 전" },
  overADayAgo: "하루 이상 전",
};
