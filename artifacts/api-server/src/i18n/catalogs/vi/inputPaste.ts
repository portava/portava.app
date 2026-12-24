import type { inputPaste as en } from "../en/inputPaste.js";
import type { Translation } from "../../index.js";

export const inputPaste: Translation<typeof en> = {
  coordinates: "Tọa độ đã dán",
  mapLink: "Liên kết bản đồ",
  line: "Dòng đã dán",
  eventLink: "Liên kết sự kiện",
  shortMapLink: "Liên kết bản đồ rút gọn",
  link: "Liên kết",
  flight: "Thông tin chuyến bay",
  hotel: "Đặt phòng khách sạn",
  event: "Sự kiện: {title}",
  shortLinkUnread: "Không thể đọc liên kết bản đồ rút gọn. Hãy mở liên kết rồi sao chép địa chỉ đầy đủ từ trình duyệt.",
  otherLinkUnread: "Liên kết này không thuộc bản đồ mà chúng tôi đọc được (Google Maps, Apple Maps, OpenStreetMap).",
  flightNotPlace: "Không thể thêm thông tin chuyến bay làm địa điểm. Thay vào đó, hãy thêm thành phố đến.",
  bookingWithoutPlace: "Không tìm thấy tên hoặc địa chỉ của chỗ ở trong thông tin đặt phòng này.",
  noAnswer: "Không thể kiểm tra mục này — hệ thống tra cứu địa điểm không trả lời.",
  lookupFailed: "Không thể kiểm tra mục này — tra cứu địa điểm bị lỗi.",
  pointUnnamed: "Không thể xác định tên của điểm này — hệ thống tra cứu địa điểm không trả lời.",
  unchecked: "Không thể kiểm tra mục này.",
  eventUnchecked: "Không thể kiểm tra liên kết sự kiện này.",
};
