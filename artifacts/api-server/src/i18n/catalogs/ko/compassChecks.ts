import type { compassChecks as en } from "../en/compassChecks.js";
import type { Translation } from "../../index.js";

export const compassChecks: Translation<typeof en> = {
  unknownHours: "여는 시간이나 닫는 시간을 확인하지 못했어요.",
  unknownPrice: "입장료를 확인하지 못했어요.",
  freeAdmission: "{name}: 무료 입장으로 안내되어 있어요.",
  note: "정확도 안내:",
  live_claim_without_verified_source: "이번 답변에서는 실시간으로 확인한 출처가 없어요. 위에 적힌 현재 상황은 방금 확인한 것이 아니라 마지막으로 알려진 정보로 봐 주세요.",
  wait_time_without_source: "이번 답변에서는 어떤 도구에서도 대기 시간 정보를 받지 못했어요. 위에 적힌 대기 시간은 측정한 값이 아니에요.",
  crowd_claim_without_observation: "이번 답변에서는 어떤 도구에서도 혼잡도 정보를 받지 못했어요. 위에서 지금 얼마나 붐빈다고 한 내용은 측정한 값이 아니에요.",
  travel_duration_without_route: "이번 답변에서는 어떤 도구에서도 경로나 이동 시간 정보를 받지 못했어요. 위에 적힌 이동 시간은 경로를 측정한 값이 아니라 추정치예요.",
  truth_class_not_qualified: "위에 나온 장소 중 하나 이상은 근거가 직접 관찰한 내용이 아니에요(예측, 추론, 서로 엇갈리는 제보, 오래된 데이터 또는 현재 근거 없음). 그 장소의 상태에 대한 설명은 문장에 따로 적혀 있지 않더라도 이 점을 감안해 주세요.",
};
