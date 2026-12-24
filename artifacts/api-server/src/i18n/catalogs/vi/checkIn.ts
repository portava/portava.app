import type { checkIn as en } from "../en/checkIn.js";
import type { Translation } from "../../index.js";

export const checkIn: Translation<typeof en> = {
  waitlisted: "Sự kiện đã đủ người — bạn đã được thêm vào danh sách chờ",
  alreadyWaitlisted: "Bạn đã ở trong danh sách chờ",
  reported: "Đã gửi báo cáo",
  closedEvent: "Sự kiện mà bạn không thể xem",
  revealAfterAcceptance: "Địa điểm gặp mặt chính xác sẽ hiện sau khi được chấp nhận",
  revealByHost: "Vị trí chính xác sẽ được chia sẻ khi người tổ chức công bố",
  exactShared: "Đã chia sẻ vị trí chính xác",
  checkedInLate: "Bạn đã check-in (được ghi nhận là đến muộn).",
  checkedIn: "Bạn đã check-in! 🎉",
  noGeofence: "Chưa thiết lập khu vực check-in",
  not_checked_in: "Chưa check-in",
  on_the_way: "Đang trên đường",
  nearby: "Ở gần",
  arrived: "Đã đến",
  late: "Đã đến (muộn)",
  no_show: "Vắng mặt",
  left: "Đã rời đi",
  unknown: "Không rõ",
  notShared: "Chưa chia sẻ",
  seenLongAgo: "Lần cuối hoạt động đã khá lâu",
  justNow: "Vừa xong",
  minutesAgo: { other: "{count} phút trước" },
  hoursAgo: { other: "{count} giờ trước" },
  overADayAgo: "Hơn một ngày trước",
};
