import type { nudges as en } from "../en/nudges.js";
import type { Translation } from "../../index.js";

export const nudges: Translation<typeof en> = {
  closedReminderTitle: "Nhắc nhở về một sự kiện đã lưu",
  closedReminderBody: "Hiện không xem được chi tiết.",

  layoverChangedTitle: "Lựa chọn khi quá cảnh đã thay đổi",
  layoverMovedTitle: "Thời gian quá cảnh của bạn đã thay đổi",
  layoverVerdict: "đánh giá về việc ra khỏi sân bay đã thay đổi",
  layoverReturnState: "thời điểm cần quay lại đã thay đổi",
  layoverTier: "mức độ quá cảnh đã thay đổi",
  layoverOptionsLost: { other: "{count} lựa chọn đã lên kế hoạch không còn phù hợp" },
  layoverOptionsGained: { other: "có thêm {count} lựa chọn phù hợp" },
  layoverUsableTime: { other: "thời gian sử dụng được thay đổi {count} phút" },
  layoverDeadline: { other: "hạn quay lại thay đổi {count} phút" },
  layoverReasonCodes: "lý do mới: {codes}",
};
