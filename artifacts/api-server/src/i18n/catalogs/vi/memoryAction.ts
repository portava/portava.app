import type { memoryAction as en } from "../en/memoryAction.js";
import type { Translation } from "../../index.js";

export const memoryAction: Translation<typeof en> = {
  saved: "Đã lưu",
  recordedOn: "Kỷ niệm này ghi lại việc có mặt ở {place} vào ngày {date}.",
  recorded: "Kỷ niệm này ghi lại việc có mặt ở {place}.",
  pastOnly: "từ kỷ niệm — ghi lại quá khứ, không phải hiện tại",
  openNow: "{place} hiện đang mở cửa.",
  closedNow: "{place} hiện đang đóng cửa.",
  checkedVia: "kiểm tra lúc {at} qua {source}",
  noCoordinates: "Địa điểm này không có tọa độ được lưu, nên không thể xác nhận dữ liệu trực tiếp nào là của địa điểm này và không thể nói gì về việc nơi này hiện có mở cửa hay không.",
  noLiveRecord: "Không có dữ liệu trực tiếp nào được xác nhận là của địa điểm này, hoặc không có nguồn trực tiếp nào trả lời, nên không thể nói gì về việc nơi này hiện có mở cửa hay không.",
  noHours: "{place}: một nguồn trực tiếp đã trả lời nhưng không công bố giờ mở cửa.",
  bothClaims: "Hai thông tin riêng biệt: một về quá khứ, một là thông tin mới về hiện tại. Không thông tin nào là bằng chứng cho thông tin kia.",
  historicalOnly: "Chỉ là thông tin về quá khứ. Thông tin này cho biết người dùng đã từng ở đâu, không cho biết nơi đó hiện ra sao — không có thông tin mới nào, nên không thể nói gì về hiện tại.",
  tripsUnread: "Không thể đọc các chuyến đi của bạn, nên chưa kiểm tra thời gian rảnh.",
  noTripChosen: "Chưa chọn chuyến đi nào, nên chưa kiểm tra thời gian rảnh.",
  freeTimeUnread: "Không thể kiểm tra thời gian rảnh của chuyến đi này.",
  whereItHappened: "Nơi diễn ra kỷ niệm này",
};
