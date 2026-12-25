import type { tripInfo as en } from "../en/tripInfo.js";
import type { Translation } from "../../index.js";

export const tripInfo: Translation<typeof en> = {
  straightLine: "이동 시간은 직선 거리로 계산한 최소 시간이며 실제 경로를 측정한 것이 아니에요. 가능하다고 표시된 일정도 실제로는 어려울 수 있어요.",
  allRouted: "이동 시간은 출발 시각을 기준으로 경로를 계산한 예상 시간이에요. 가능하다고 표시된 일정도 차질이 생길 수 있어요.",
  someRouted: "일부 이동 시간은 경로를 계산한 예상 시간이고, 나머지는 직선 거리로 계산한 최소 시간이며 실제 경로를 측정한 것이 아니에요. 가능하다고 표시된 일정도 실제로는 어려울 수 있어요.",
  emergencyNumbers: "긴급 전화번호는 도착 후 현지에서 확인하세요. 지역마다 다르고 바뀔 수 있어요.",
  entryRules: "입국 및 비자 규정은 예고 없이 바뀌어요. Portava는 마지막 확인 날짜와 함께 정리된 정보를 보여 줘요. 여행 전에 항상 정부 공식 출처에서 확인하세요.",
  addLanding: "도착 현황판을 채우려면 착륙 시각이 있는 항공편 예약을 추가하세요.",
  reviewDraft: "이 여행을 만들려면 검토하고 확인하세요.",
  privatePlan: "비공개 계획",
  planNotLoaded: "계획을 불러오지 못함",
  beforeTrip: "여행 전",
  afterTrip: "여행 후",
  tripDay: "{number}일차",
  madeItTo: "‘{plan}’에 다녀왔나요?",
  madeItToThatPlan: "그 계획대로 다녀왔나요?",
  fromSuggestion: "추천에서 추가됨: {why}",
  fromIdeas: "자유 시간 아이디어에서 추가했어요.",
};
