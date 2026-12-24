import type { confidence as en } from "../en/confidence.js";
import type { Translation } from "../../index.js";

export const confidence: Translation<typeof en> = {
  verified_live: "Đã xác minh trực tiếp",
  community_reported: "Cộng đồng báo",
  historical: "Dữ liệu trước đây",
  ai_inference: "AI suy luận",
  cantVerify: "Hiện chưa xác minh được tình trạng trực tiếp — đang hiển thị thông tin gần nhất.",
  listingUnmatched: "Thông tin vừa lấy từ Foursquare; chưa khớp với địa điểm nào trên Portava nên chưa được xác minh trực tiếp.",
  listingMatched: "Khớp với dữ liệu trực tiếp của Foursquare (cùng tên, cách địa điểm này không quá 150 m).",
  ticketListing: "Thông tin vừa lấy từ Ticketmaster; không phải sự kiện trên Portava nên chưa được xác minh trực tiếp.",
  columnCategory: "Loại",
  columnCity: "Thành phố",
  columnRating: "Đánh giá",
};
