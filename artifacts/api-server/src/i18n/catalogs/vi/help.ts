import type { help as en } from "../en/help.js";
import type { Translation } from "../../index.js";

export const help: Translation<typeof en> = {
  stored: "Chúng tôi đang báo cho người tổ chức của bạn. Chỉ người tổ chức được báo, những người khác trong vòng kết nối của bạn thì không. Hãy giữ an toàn.",
  self: "Bạn là người tổ chức ở đây nên không có cảnh báo nào được gửi cho người tổ chức. Hãy mở Về an toàn hoặc liên hệ trực tiếp với người bạn tin tưởng.",
  no_host: "Ở đây không có người tổ chức nào được liên kết nên không có cảnh báo nào được gửi cho người tổ chức. Hãy mở Về an toàn hoặc liên hệ trực tiếp với người bạn tin tưởng.",
  nobody: "Yêu cầu giúp đỡ của bạn đã được lưu và vòng kết nối của bạn có thể thấy, nhưng chúng tôi không thể báo cho người tổ chức của bạn. Vui lòng liên hệ trực tiếp với họ.",
  uncertain: "Yêu cầu giúp đỡ của bạn đã được lưu và vòng kết nối của bạn có thể thấy, nhưng chúng tôi không xác nhận được người tổ chức của bạn đã được báo hay chưa. Vui lòng liên hệ trực tiếp với họ.",
  unreachable: "Yêu cầu giúp đỡ của bạn đã được lưu và vòng kết nối của bạn có thể thấy, nhưng người tổ chức của bạn hiện không thể nhận cảnh báo. Vui lòng liên hệ trực tiếp với họ.",
  nobodyAlone: "Yêu cầu giúp đỡ của bạn đã được lưu, nhưng chúng tôi không thể báo cho người tổ chức của bạn. Vui lòng liên hệ trực tiếp với họ.",
  uncertainAlone: "Yêu cầu giúp đỡ của bạn đã được lưu, nhưng chúng tôi không xác nhận được người tổ chức của bạn đã được báo hay chưa. Vui lòng liên hệ trực tiếp với họ.",
  unreachableAlone: "Yêu cầu giúp đỡ của bạn đã được lưu, nhưng người tổ chức của bạn hiện không thể nhận cảnh báo. Vui lòng liên hệ trực tiếp với họ.",
  contactsNotSaved: "Hẹn giờ của bạn đã được lưu. Việc giám sát chưa bắt đầu. Chúng tôi không thể lưu những người liên hệ tin cậy của bạn. Họ sẽ không nhận được cảnh báo — vui lòng thêm lại họ.",
  alertsUncertain: "Chúng tôi không xác nhận được rằng mọi người đều đã được báo. Vui lòng liên hệ trực tiếp với ai đó nếu bạn có thể.",
  aTraveler: "Một du khách",
  areaUnavailable: "Tạm thời không xem được vị trí",
  areaUnknown: "Không rõ vị trí",
  nightlife_plan: "Đây là kế hoạch vui chơi về đêm",
  late_night_activity: "Hoạt động này bắt đầu vào đêm khuya",
  solo_activity: "Bạn đi một mình",
  location_caution_flag: "Khu vực này có cảnh báo du lịch",
  location_caution_unknown: "Chúng tôi không kiểm tra được cảnh báo du lịch của khu vực này",
  new_city: "Bạn đang khám phá một thành phố mới",
};
