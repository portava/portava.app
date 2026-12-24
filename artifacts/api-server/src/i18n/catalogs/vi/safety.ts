import type { safety as en } from "../en/safety.js";
import type { Translation } from "../../index.js";

export const safety: Translation<typeof en> = {
  anUnknownArea: "một khu vực không xác định",
  aScheduledTime: "đã hẹn",

  reminderTitle: "Check-in Về an toàn",
  reminderBody: "Bạn đã về an toàn chưa? Chạm để xác nhận bạn vẫn ổn.",
  missedTitle: "Bạn đã lỡ check-in Về an toàn",
  missedBody: "Đã hết giờ hẹn. Chạm để xác nhận bạn vẫn ổn hoặc nhờ giúp đỡ.",
  checkInPromptTitle: "🛡️ Check-in Về an toàn",
  checkInPromptBody: "Hãy check-in trước khi cảnh báo được gửi đi",
  checkInPromptBodyLeft: "Hãy check-in — còn {time} trước khi cảnh báo được gửi đi",

  alertTitle: "{name} đã lỡ giờ check-in",
  alertBody: "Lần cuối họ ở {area}, dự kiến trở về lúc {time}",
  alertBodyPlace: "Lần cuối họ ở quanh {place}, {area}, dự kiến trở về lúc {time}",
  alertBodyPlanUnchecked: "Lần cuối họ ở {area} (họ có kế hoạch nhưng chúng tôi không kiểm tra được địa điểm), dự kiến trở về lúc {time}",
  clearedTitle: "{name} đã an toàn",
  clearedBody: "{name} đã xác nhận vẫn ổn",
  clearedBodyNobody: "Họ đã xác nhận vẫn ổn",

  liveShareTitle: "{actor} đã chia sẻ vị trí",
  liveShareBody: "Đang chia sẻ vị trí trực tiếp. Tọa độ chính xác không được hiển thị.",
  liveShareHidden: "Đang chia sẻ vị trí trực tiếp — mở ứng dụng để xem.",
  contactAddedTitle: "{actor} đã chia sẻ vị trí với bạn",
  contactAddedBody: "{actor} đã thêm bạn làm người liên hệ Về an toàn",
  locationRemoved: "[vị trí]",
  coordinatesRemoved: "[đã ẩn vị trí]",
  addressRemoved: "[đã ẩn địa chỉ]",

  alarmTitle: "Cảnh báo an toàn",
  alarmBody: "{actor} đã phát cảnh báo an toàn",
  alarmBody_need_help: "{actor} đang cần giúp đỡ",
  alarmBody_heads_up: "{actor} đã gửi lưu ý về an toàn",
  alarmBody_all_clear: "{actor} đã báo MỌI THỨ ĐỀU ỔN",
  allClearTitle: "Mọi thứ đều ổn",
  allClearBody: "{actor} đã báo MỌI THỨ ĐỀU ỔN",

  needHelpTitle: "Cảnh báo an toàn trong Vòng kết nối",
  needHelpBody: "{actor} có thể cần giúp đỡ. Chạm để hỏi thăm họ.",
  needHelpBodyIn: "{actor} có thể cần giúp đỡ trong {context}. Chạm để hỏi thăm họ.",

  buddyAlertTitle: "Cảnh báo an toàn",
  buddyAlertBody: "Có một cảnh báo an toàn về bạn đồng hành đang chờ xử lý.",
  buddyAlertBodyUnchecked: "Có một cảnh báo khẩn cấp vừa đến. Chúng tôi chưa kiểm tra được cảnh báo liên quan đến ai. Hãy mở danh sách.",

  returnTitle_explore: "Bạn có thêm thời gian quá cảnh",
  returnTitle_start_heading_back: "Bắt đầu quay lại sân bay",
  returnTitle_leave_now: "Quay lại sân bay ngay",
  returnTitle_get_help: "Bạn có thể lỡ chuyến nối tiếp",
  returnBody_explore: "Bạn còn thời gian — hãy khám phá.",
  returnBody_start_heading_back: "Hãy thu xếp và lên đường quay về.",
  returnBody_leave_now: "Hãy quay lại sân bay ngay bây giờ.",
  returnBody_get_help: "Bạn có thể lỡ chuyến nối tiếp — hãy đến sân bay và nhờ hỗ trợ.",
  bookedTravelerTitle: "Du khách đã đặt bạn",
  bookedTravelerBody: "Du khách đã đặt bạn đang quay lại sân bay.",
};
