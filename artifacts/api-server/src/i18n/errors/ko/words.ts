import type { Words } from "../translate.js";

/**
 * Words of ours that stand in a refusal as a value: the state of an event, a category, a field. The list has the name
 * of the value in the sentences, and each word as the server writes it. Machine-made, like the sentences.
 * States and nouns stand bare: the sentence puts ‘…’ 상태, or a noun of its own, behind them, so no particle depends on them.
 */
export const words: Words = {
  inviteStatus: { accepted: "수락됨", declined: "거절됨", cancelled: "취소됨", expired: "만료됨" },
  requestStatus: { accepted: "수락됨", approved: "승인됨", declined: "거절됨", cancelled: "취소됨", expired: "만료됨" },
  offerStatus: { accepted: "수락됨", declined: "거절됨", withdrawn: "철회됨", expired: "만료됨" },
  layoverStatus: { completed: "완료됨", cancelled: "취소됨", expired: "종료됨" },
  tripRole: { owner: "여행 소유자", co_host: "공동 호스트", member: "멤버", viewer: "보기 전용" },
  tripStatus: {
    draft: "초안", planning: "계획 중", upcoming: "예정", active: "진행 중", completed: "완료됨", cancelled: "취소됨", archived: "보관됨", finished: "종료됨", "something else": "기타",
  },
  planStatus: {
    draft: "초안", proposed: "제안됨", tentative: "미확정", confirmed: "확정됨", in_progress: "진행 중", done: "완료됨", moved: "일정 변경됨", cancelled: "취소됨", skipped: "건너뜀",
    finished: "종료됨", "something else": "기타",
  },
  routeStatus: { draft: "초안", active: "사용 중", completed: "완료됨", cancelled: "취소됨" },
  eventState: { draft: "임시 저장", open: "모집 중", full: "정원 마감", waitlist: "대기 명단 접수 중", started: "진행 중", completed: "종료됨", cancelled: "취소됨", archived: "보관됨" },
  bookingStatus: {
    pending: "대기 중", requested: "요청됨", confirmed: "확정됨", scheduled: "예정됨", in_progress: "진행 중", completed: "완료됨", completed_pending_traveler_confirmation: "여행자 확인 대기 중",
    cancelled: "취소됨", cancelled_by_traveler: "여행자가 취소함", cancelled_by_buddy: "버디가 취소함", declined: "거절됨", expired: "만료됨", disputed: "분쟁 중", no_show_pending: "노쇼 확인 중",
  },
  buddyStatus: { draft: "초안", pending: "검토 중", active: "활성", paused: "일시 중지됨", rejected: "거절됨", suspended: "이용 정지됨" },
  storyState: { active: "표시 중", expired: "만료됨", saved: "저장됨", deleted: "삭제됨", removed: "게시 중단됨" },
  memoryState: {
    candidate: "초안", confirmed: "확정됨", active: "게시됨", archived: "보관됨", rejected: "거절됨", merged: "병합됨", deleted: "삭제됨", finished: "종료됨",
  },
  postStatus: { published: "게시됨", canceled: "취소됨", expired: "만료됨" },
  mediaKind: { image: "사진", video: "동영상" },
  feed: { for_you: "‘추천’", following: "‘팔로잉’" },
  buddyCategory: {
    arrival: "도착 지원", city: "시티 투어", nightlife: "나이트라이프", language: "언어 지원", content: "사진·영상 촬영", food: "맛집", nature: "자연", culture: "문화", adventure: "모험",
    shopping: "쇼핑", wellness: "웰니스", other: "기타", layover: "경유", group: "그룹",
  },
  supportCategory: {
    cash_dispute: "현금 분쟁", refund_request: "환불 요청", buddy_no_show: "버디 노쇼", traveler_no_show: "여행자 노쇼", venue_scam: "업소 사기",
    off_app_payment: "앱 외부 결제", route_changed: "경로 변경", fake_profile: "가짜 프로필", other: "기타",
  },
  changeField: { date: "날짜", start_time: "시작 시간", duration_h: "이용 시간", service: "서비스", price_usd: "가격" },
  /** What only the person who added a private plan can change. */
  planField: { title: "제목", notes: "메모", privacy: "공개 설정", place: "장소" },
  /** The parts of a trip that are read one by one. */
  tripPart: {
    stages: "구간", legs: "이동 구간", commitments: "정해진 일정", "plan items": "계획 항목", outcomes: "결과", goals: "목표", "decision tasks": "결정할 일", proposals: "제안",
    "proposal votes": "제안 투표", risks: "위험 요소",
  },
  /** For whom an event is. */
  eventAudience: { circle: "서클", trip: "여행 멤버" },
  checkpointStatus: { open: "대기 중", met: "만남 완료", cancelled: "취소됨" },
  flightTime: {
    arrivalLocal: "도착 시간", departureLocal: "출발 시간", boardingLocal: "탑승 시간", newDepartureLocal: "새 출발 시간", newBoardingLocal: "새 탑승 시간",
    estimatedDepartureAt: "예상 출발 시간", estimatedArrivalAt: "예상 도착 시간",
  },
  /** What the owner set for a Memory, with the quotation marks the sentence has. */
  memorySettings: {
    "“Don't resurface”": "‘다시 보여주지 않기’", "“Don't include in recaps”": "‘돌아보기에 포함하지 않기’", "“Keep private forever”": "‘영원히 비공개로 유지’",
    "“Don't use for personalization”": "‘맞춤 추천에 사용하지 않기’",
  },
  zones: { "{zone} time": "{zone} 시간대", "the time of a place whose time zone we do not know": "시간대를 알 수 없는 장소의 시간" },
};
