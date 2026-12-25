import type { inputPaste as en } from "../en/inputPaste.js";
import type { Translation } from "../../index.js";

export const inputPaste: Translation<typeof en> = {
  coordinates: "붙여넣은 좌표",
  mapLink: "지도 링크",
  line: "붙여넣은 줄",
  eventLink: "이벤트 링크",
  shortMapLink: "단축된 지도 링크",
  link: "링크",
  flight: "항공편 정보",
  hotel: "호텔 예약",
  event: "이벤트: {title}",
  shortLinkUnread: "단축된 지도 링크는 읽을 수 없어요. 링크를 연 다음 브라우저에서 전체 주소를 복사해 주세요.",
  otherLinkUnread: "읽을 수 있는 지도(Google 지도, Apple 지도, OpenStreetMap)의 링크가 아니에요.",
  flightNotPlace: "항공편 정보는 장소로 추가할 수 없어요. 대신 목적지 도시를 추가해 주세요.",
  bookingWithoutPlace: "이 예약에서 숙소 이름이나 주소를 찾지 못했어요.",
  noAnswer: "확인하지 못했어요. 장소 조회에서 응답이 없었어요.",
  lookupFailed: "확인하지 못했어요. 장소 조회에 실패했어요.",
  pointUnnamed: "이 지점의 이름을 찾지 못했어요. 장소 조회에서 응답이 없었어요.",
  unchecked: "이 항목은 확인하지 못했어요.",
  eventUnchecked: "이 이벤트 링크를 확인하지 못했어요.",
};
