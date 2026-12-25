import type { memoryText as en } from "../en/memoryText.js";
import type { Translation } from "../../index.js";

export const memoryText: Translation<typeof en> = {
  title: "“{title}”",
  fromDate: "{date}의 추억",
  inPlace: "{place}에서의 추억",
  place: "{place}에서",
  photos: { other: "사진 {count}장" },
  andPeople: { other: "{count}명과 함께" },
  people: { other: "{count}명과 함께" },
  caption: "직접 쓴 글: “{caption}”",
  nothing: "이 추억에는 아직 요약할 내용이 없어요.",
  aiDisclosure: "선택해서 쓰는 AI 요약이에요. 요약을 요청하면 Portava가 해당 추억 하나에 관한 몇 가지 사실을 AI 서비스(호스팅 업체의 AI 연동을 통한 OpenAI)로 보내 짧은 요약 초안을 만들어요. 보내는 내용은 직접 쓴 그대로의 제목과 설명, 날짜, 추억에 저장된 도시와 국가(위치를 덜 보이게 설정했다면 그보다 적거나 보내지 않음), 그리고 사진과 태그된 사람의 수예요. 지도 좌표, 태그한 사람의 이름, 사진 설명, 다른 사람이 쓴 내용은 절대 보내지 않아요. 다시 꺼내 보여 주지 않기, 영원히 비공개로 유지, 맞춤 추천에 사용하지 않기로 설정한 추억도 절대 보내지 않아요. 초안은 그 사실들과 대조해 확인하고 회원님에게만 보여 주며, 직접 사용하기로 선택하지 않는 한 Portava에 저장되지 않아요. 언제든지 끌 수 있어요.",
  control_DO_NOT_RESURFACE: "‘다시 꺼내 보여 주지 않기’",
  control_DO_NOT_INCLUDE_IN_RECAPS: "‘돌아보기에 포함하지 않기’",
  control_KEEP_PRIVATE_FOREVER: "‘영원히 비공개로 유지’",
  control_RETAIN_BUT_DO_NOT_PERSONALIZE: "‘맞춤 추천에 사용하지 않기’",
  notSent: "이 추억에는 {names} 설정이 켜져 있어서 AI로 보내지 않아요. 추억 설정에서 바꿀 수 있어요.",
  returningTo: "다시 찾은 {id}",
  travellingWith: "{id}님과 함께한 여행",
};
