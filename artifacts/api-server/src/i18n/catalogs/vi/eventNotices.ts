import type { eventNotices as en } from "../en/eventNotices.js";
import type { Translation } from "../../index.js";

export const eventNotices: Translation<typeof en> = {
  anEventFirst: "Một sự kiện",
  theEvent: "sự kiện",
  yourEvent: "sự kiện của bạn",
  eventFirst: "Sự kiện",

  updatedTitle: "Sự kiện đã thay đổi",
  updatedBody: "“{event}” vừa được cập nhật — hãy xem chi tiết.",
  cancelledTitle: "Sự kiện đã bị hủy",
  cancelledBody: "“{event}” đã bị hủy.",
  cancelledBodyByHost: "“{event}” đã bị người tổ chức hủy.",
  postponedTitle: "Sự kiện bị hoãn",
  postponedBody: "“{event}” đã bị hoãn. Hãy chờ thông tin tiếp theo.",
  announcementTitle: "Cập nhật: {event}",
  reviewTitle: "Sự kiện thế nào?",
  reviewBody: "Hãy để lại đánh giá cho “{event}” — ý kiến của bạn giúp ích cho cộng đồng.",
  reviewBodyShort: "Hãy để lại đánh giá cho “{event}”",

  joinRequestTitle: "Yêu cầu tham gia mới",
  joinRequestBody: "Có người muốn tham gia “{event}”",
  joinApprovedTitle: "Bạn đã được tham gia! 🎉",
  joinApprovedBody: "Yêu cầu tham gia “{event}” của bạn đã được chấp nhận.",
  joinDeclinedTitle: "Yêu cầu tham gia bị từ chối",
  joinDeclinedBody: "Yêu cầu tham gia “{event}” của bạn đã bị từ chối.",
  inviteTitle: "Bạn được mời!",
  inviteBody: "Bạn nhận được một lời mời tham gia sự kiện.",

  spotOpenedTitle: "Vừa có chỗ trống!",
  spotOpenedBody: "Bạn là người tiếp theo trong danh sách chờ. Mở sự kiện để xem thời hạn và nhận chỗ.",
  spotWithdrawnTitle: "Chỗ không còn nữa",
  spotWithdrawnBody: "Người tổ chức đã giảm số chỗ. Bạn vẫn giữ vị trí trong danh sách chờ.",
  spotWithdrawnBodyLong: "Người tổ chức đã giảm số chỗ nên chỗ dành cho bạn đã bị thu hồi. Bạn vẫn giữ vị trí trong danh sách chờ.",
  historyConsent: "Dùng thể loại của những sự kiện công khai trước đây mà tôi được xác nhận đã tham gia để cá nhân hóa gợi ý sự kiện ở mục này cho đến thời hạn đã chọn. Tôi có thể rút lại quyền này bất cứ lúc nào.",
};
