import type { Words } from "../translate.js";

/**
 * Words of ours that stand in a refusal as a value: the state of an event, a category, a field. The list has the name
 * of the value in the sentences, and each word as the server writes it. Machine-made, like the sentences.
 */
export const words: Words = {
  inviteStatus: { accepted: "đã được chấp nhận", declined: "đã bị từ chối", cancelled: "đã bị hủy", expired: "đã hết hạn" },
  requestStatus: { accepted: "đã được chấp nhận", approved: "đã được duyệt", declined: "đã bị từ chối", cancelled: "đã bị hủy", expired: "đã hết hạn" },
  offerStatus: { accepted: "đã được chấp nhận", declined: "đã bị từ chối", withdrawn: "đã được rút lại", expired: "đã hết hạn" },
  layoverStatus: { completed: "đã hoàn tất", cancelled: "đã bị hủy", expired: "đã kết thúc" },
  tripRole: { owner: "chủ chuyến đi", co_host: "đồng tổ chức", member: "thành viên", viewer: "người xem" },
  tripStatus: {
    draft: "bản nháp", planning: "đang lên kế hoạch", upcoming: "sắp diễn ra", active: "đang diễn ra", completed: "đã hoàn tất", cancelled: "đã hủy",
    archived: "đã lưu trữ", finished: "đã kết thúc", "something else": "trạng thái khác",
  },
  planStatus: {
    draft: "bản nháp", proposed: "đã đề xuất", tentative: "dự kiến", confirmed: "đã xác nhận", in_progress: "đang diễn ra", done: "đã xong", moved: "đã dời",
    cancelled: "đã hủy", skipped: "đã bỏ qua", finished: "đã kết thúc", "something else": "trạng thái khác",
  },
  routeStatus: { draft: "bản nháp", active: "đang dùng", completed: "đã hoàn tất", cancelled: "đã hủy" },
  eventState: {
    draft: "bản nháp", open: "đang mở", full: "đã đủ người", waitlist: "có danh sách chờ", started: "đang diễn ra", completed: "đã kết thúc", cancelled: "đã hủy", archived: "đã lưu trữ",
  },
  bookingStatus: {
    pending: "đang chờ", requested: "đã yêu cầu", confirmed: "đã xác nhận", scheduled: "đã lên lịch", in_progress: "đang diễn ra", completed: "đã hoàn tất",
    completed_pending_traveler_confirmation: "chờ du khách xác nhận", cancelled: "đã hủy", cancelled_by_traveler: "du khách đã hủy", cancelled_by_buddy: "bạn đồng hành đã hủy",
    declined: "đã từ chối", expired: "đã hết hạn", disputed: "có tranh chấp", no_show_pending: "đang xem xét vắng mặt",
  },
  buddyStatus: { draft: "bản nháp", pending: "đang chờ duyệt", active: "đang hoạt động", paused: "đang tạm dừng", rejected: "bị từ chối", suspended: "bị tạm khóa" },
  storyState: { active: "đang hiển thị", expired: "đã hết hạn", saved: "đã lưu", deleted: "đã xóa", removed: "đã bị gỡ" },
  memoryState: {
    candidate: "bản nháp", confirmed: "đã xác nhận", active: "đã đăng", archived: "đã lưu trữ", rejected: "đã bị từ chối", merged: "đã được gộp", deleted: "đã xóa", finished: "đã kết thúc",
  },
  postStatus: { published: "đã đăng", canceled: "đã hủy", expired: "đã hết hạn" },
  mediaKind: { image: "ảnh", video: "video" },
  feed: { for_you: "“Dành cho bạn”", following: "“Đang theo dõi”" },
  buddyCategory: {
    arrival: "khi mới đến", city: "thành phố", nightlife: "giải trí về đêm", language: "ngôn ngữ", content: "nội dung", food: "ẩm thực", nature: "thiên nhiên", culture: "văn hóa",
    adventure: "phiêu lưu", shopping: "mua sắm", wellness: "chăm sóc sức khỏe", other: "khác", layover: "quá cảnh", group: "nhóm",
  },
  supportCategory: {
    cash_dispute: "tranh chấp tiền mặt", refund_request: "yêu cầu hoàn tiền", buddy_no_show: "bạn đồng hành không đến", traveler_no_show: "du khách không đến", venue_scam: "lừa đảo tại địa điểm",
    off_app_payment: "thanh toán ngoài ứng dụng", route_changed: "thay đổi lộ trình", fake_profile: "hồ sơ giả mạo", other: "khác",
  },
  changeField: { date: "ngày", start_time: "giờ bắt đầu", duration_h: "thời lượng", service: "dịch vụ", price_usd: "giá" },
  /** What only the person who added a private plan can change. */
  planField: { title: "tiêu đề", notes: "ghi chú", privacy: "quyền riêng tư", place: "địa điểm" },
  /** The parts of a trip that are read one by one. */
  tripPart: {
    stages: "các chặng", legs: "các đoạn di chuyển", commitments: "các lịch hẹn", "plan items": "các mục kế hoạch", outcomes: "các kết quả", goals: "các mục tiêu",
    "decision tasks": "các việc cần quyết định", proposals: "các đề xuất", "proposal votes": "các phiếu bầu", risks: "các rủi ro",
  },
  /** For whom an event is. */
  eventAudience: { circle: "vòng kết nối", trip: "chuyến đi" },
  checkpointStatus: { open: "đang mở", met: "đã gặp nhau", cancelled: "đã hủy" },
  flightTime: {
    arrivalLocal: "Giờ đến", departureLocal: "Giờ khởi hành", boardingLocal: "Giờ lên máy bay", newDepartureLocal: "Giờ khởi hành mới", newBoardingLocal: "Giờ lên máy bay mới",
    estimatedDepartureAt: "Giờ khởi hành dự kiến", estimatedArrivalAt: "Giờ đến dự kiến",
  },
  /** What the owner set for a Memory, with the quotation marks the sentence has. */
  memorySettings: {
    "“Don't resurface”": "“Không nhắc lại”", "“Don't include in recaps”": "“Không đưa vào tổng kết”", "“Keep private forever”": "“Giữ riêng tư mãi mãi”",
    "“Don't use for personalization”": "“Không dùng để cá nhân hóa”",
  },
  zones: { "{zone} time": "giờ {zone}", "the time of a place whose time zone we do not know": "giờ của một nơi mà chúng tôi không biết múi giờ" },
};
