import type { memoryAction as en } from "../en/memoryAction.js";
import type { Translation } from "../../index.js";

export const memoryAction: Translation<typeof en> = {
  saved: "저장됨",
  recordedOn: "이 추억에는 {date}에 {place}에 있었다고 기록되어 있어요.",
  recorded: "이 추억에는 {place}에 있었다고 기록되어 있어요.",
  pastOnly: "추억에서 가져온 정보(지금이 아닌 과거의 기록)",
  openNow: "{place}: 지금 영업 중이에요.",
  closedNow: "{place}: 지금 영업하지 않아요.",
  checkedVia: "{at}에 {source}에서 확인함",
  noCoordinates: "이 장소에는 저장된 좌표가 없어서 실시간 기록이 이 장소의 것인지 확인할 수 없어요. 그래서 지금 영업 중인지 말할 수 없어요.",
  noLiveRecord: "이 장소로 확인된 실시간 기록이 없거나 실시간 출처에서 응답이 없었어요. 그래서 지금 영업 중인지 말할 수 없어요.",
  noHours: "{place}: 실시간 출처에서 응답이 왔지만 영업시간은 나와 있지 않았어요.",
  bothClaims: "서로 다른 두 가지 내용이에요. 하나는 과거 기록이고, 하나는 지금 새로 확인한 정보예요. 한쪽을 다른 쪽의 근거로 보지 마세요.",
  historicalOnly: "과거 기록일 뿐이에요. 어디에 있었는지를 알려 줄 뿐 그곳의 지금 상황은 아니에요. 새로 확인한 정보가 없어서 현재에 대해서는 말할 수 없어요.",
  tripsUnread: "내 여행을 불러오지 못해서 빈 시간을 확인하지 않았어요.",
  noTripChosen: "선택한 여행이 없어서 빈 시간을 확인하지 않았어요.",
  freeTimeUnread: "이 여행의 빈 시간을 확인하지 못했어요.",
  whereItHappened: "이 추억이 만들어진 곳",
};
