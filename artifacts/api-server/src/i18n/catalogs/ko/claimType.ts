import type { claimType as en } from "../en/claimType.js";
import type { Translation } from "../../index.js";

export const claimType: Translation<typeof en> = {
  crowd_level: "혼잡도",
  crowd_trajectory: "혼잡 추이",
  crowd_mix: "손님 구성",
  crowd_direction: "인파 이동 방향",
  crowd: "혼잡도",
  queue_wait: "줄 대기 시간",
  service_wait: "서비스 대기 시간",
  access_walk_in: "예약 없이 방문 가능 여부",
  access_reservation: "예약",
  access_dress: "복장 규정",
  price_cover: "입장료",
  price: "가격",
  music_current: "지금 나오는 음악",
  inventory_status: "재고·자리 현황",
  transit_condition: "교통 상황",
  experience_next_move: "다음에 갈 곳",
  vibe_state: "분위기",
  vibe: "분위기",
  event_status: "이벤트 상태",
  closure_state: "영업 종료 여부",
  structural: "장소 기본 정보",
};
