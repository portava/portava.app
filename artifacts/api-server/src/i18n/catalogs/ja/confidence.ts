import type { confidence as en } from "../en/confidence.js";
import type { Translation } from "../../index.js";

export const confidence: Translation<typeof en> = {
  verified_live: "ライブで確認済み",
  community_reported: "コミュニティからの情報",
  historical: "過去のデータ",
  ai_inference: "AIによる推測",
  cantVerify: "現在、最新の状況を確認できません。代わりに、最後にわかっている情報を表示しています。",
  listingUnmatched: "取得したばかりのFoursquareの掲載情報です。Portavaの場所とは照合できていないため、ライブで確認済みではありません。",
  listingMatched: "Foursquareの最新の記録と一致しました（同じ名前で、この場所から150m以内）。",
  ticketListing: "取得したばかりのTicketmasterの掲載情報です。Portavaのイベントではないため、ライブで確認済みではありません。",
  columnCategory: "カテゴリー",
  columnCity: "都市",
  columnRating: "評価",
};
