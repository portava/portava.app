import type { heartbeat as en } from "../en/heartbeat.js";
import type { Translation } from "../../index.js";

export const heartbeat: Translation<typeof en> = {
  overlaps: "\"{first}\" ({start}–{end}) trùng giờ với \"{second}\" lúc {time}.",
  shortGap: "\"{first}\" kết thúc lúc {end}, \"{second}\" bắt đầu lúc {time} — chỉ cách nhau {gap} nhưng đi đến đó mất khoảng {min}.",
  weatherClash: "\"{title}\" ngày {day} không hợp với dự báo thời tiết ({weather}, {mm} mm) — đây là hoạt động ngoài trời.",
  meetupCancelled: "\"{title}\" gắn với một buổi gặp mặt đã bị hủy.",
  cancelled: "\"{title}\" đã bị hủy.",
  cancelledNote: "\"{title}\" đã bị hủy — {note}.",
  delayed: "Phương tiện đến \"{title}\" trễ khoảng {min}.",
  delayedNote: "Phương tiện đến \"{title}\" trễ khoảng {min} — {note}.",
  mayBeClosed: "\"{title}\" có thể đóng cửa vào giờ đã định.",
  mayBeClosedNote: "\"{title}\" có thể đóng cửa vào giờ đã định — {note}.",
  startLater: "{issue} Gợi ý: bắt đầu \"{title}\" muộn hơn {min}.",
  startEarlier: "{issue} Gợi ý: bắt đầu \"{title}\" sớm hơn {min} để đủ thời gian.",
  shiftLater: "{issue} Gợi ý: dời muộn hơn {min}.",
  markCancelled: "{issue} Gợi ý: đánh dấu là đã hủy. Mọi thứ khác giữ nguyên.",
  markCancelledMoveUp: "{issue} Gợi ý: đánh dấu là đã hủy và dời \"{title}\" lên sớm để tận dụng thời gian trống. Mọi thứ khác giữ nguyên.",
  indoorInstead: "{issue} Hãy cân nhắc hoạt động trong nhà hoặc đổi ngày.",
  markTentative: "{issue} Gợi ý: để ở trạng thái dự kiến đến khi xác nhận được giờ mở cửa.",
  rainOn: "Mưa ngày {day}",
  rainOnDetail: "{weather}, {mm} mm — kế hoạch ngày đó có thể cần phương án trong nhà.",
  gone: "{title}: mục này không còn nữa",
  fixed: "{title}: mục này đã cố định — không bao giờ tự động dời",
  notPermitted: "{title}: cài đặt lái tự động của bạn không cho phép",
};
