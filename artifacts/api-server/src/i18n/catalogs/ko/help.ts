import type { help as en } from "../en/help.js";
import type { Translation } from "../../index.js";

export const help: Translation<typeof en> = {
  stored: "호스트에게 알리고 있어요. 호스트에게만 알리고, 서클의 다른 사람에게는 알리지 않아요. 안전하게 계세요.",
  self: "이곳의 호스트가 회원님 본인이라 호스트 알림을 보내지 않았어요. 안전 귀가를 열거나 믿을 수 있는 사람에게 직접 연락하세요.",
  no_host: "여기에는 연결된 호스트가 없어 호스트 알림을 보내지 않았어요. 안전 귀가를 열거나 믿을 수 있는 사람에게 직접 연락하세요.",
  nobody: "도움 요청이 저장됐지만, 호스트에게 알리지 못했어요. 호스트에게 직접 연락해 주세요.",
  uncertain: "도움 요청이 저장됐지만, 호스트에게 알림이 갔는지 확인하지 못했어요. 호스트에게 직접 연락해 주세요.",
  unreachable: "도움 요청이 저장됐지만, 호스트가 지금 알림을 받을 수 없어요. 호스트에게 직접 연락해 주세요.",
  contactsNotSaved: "타이머가 저장됐어요. 모니터링은 아직 시작되지 않았어요. 신뢰하는 연락처를 저장하지 못했어요. 이 연락처로는 알림이 가지 않으니 다시 추가해 주세요.",
  alertsUncertain: "모두에게 알림이 갔는지 확인하지 못했어요. 가능하면 누군가에게 직접 연락해 주세요.",
  aTraveler: "한 여행자",
  areaUnavailable: "위치를 일시적으로 확인할 수 없음",
  areaUnknown: "위치를 알 수 없음",
  nightlife_plan: "나이트라이프를 즐기는 일정",
  late_night_activity: "늦은 밤에 시작하는 활동",
  solo_activity: "혼자 하는 활동",
  location_caution_flag: "여행 주의보가 있는 지역",
  location_caution_unknown: "여행 주의보를 확인하지 못한 지역",
  new_city: "처음 둘러보는 도시",
};
