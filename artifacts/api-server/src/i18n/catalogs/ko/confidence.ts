import type { confidence as en } from "../en/confidence.js";
import type { Translation } from "../../index.js";

export const confidence: Translation<typeof en> = {
  verified_live: "실시간 확인됨",
  community_reported: "커뮤니티 제보",
  historical: "과거 데이터",
  ai_inference: "AI 추론",
  cantVerify: "지금은 실시간 상황을 확인할 수 없어, 마지막으로 알려진 정보를 대신 표시해요.",
  listingUnmatched: "방금 가져온 Foursquare 정보예요. Portava의 장소와 연결되지 않아 실시간으로 확인된 정보는 아니에요.",
  listingMatched: "실시간 Foursquare 기록과 연결됐어요(이름이 같고 이 장소에서 150m 이내).",
  ticketListing: "방금 가져온 Ticketmaster 정보예요. Portava의 이벤트가 아니라서 실시간으로 확인된 정보는 아니에요.",
  columnCategory: "카테고리",
  columnCity: "도시",
  columnRating: "평점",
};
