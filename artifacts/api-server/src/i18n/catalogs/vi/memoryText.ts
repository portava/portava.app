import type { memoryText as en } from "../en/memoryText.js";
import type { Translation } from "../../index.js";

export const memoryText: Translation<typeof en> = {
  title: "“{title}”",
  fromDate: "Kỷ niệm từ {date}",
  inPlace: "Kỷ niệm ở {place}",
  place: "ở {place}",
  photos: { other: "{count} ảnh" },
  andPeople: { other: "cùng {count} người" },
  people: { other: "Cùng {count} người" },
  caption: "Bạn đã viết: “{caption}”",
  nothing: "Kỷ niệm này chưa có thông tin nào để tóm tắt.",
  aiDisclosure: "Bản tóm tắt bằng AI, không bắt buộc. Khi bạn yêu cầu một bản, Portava gửi một vài thông tin về riêng kỷ niệm đó đến một dịch vụ AI (OpenAI, thông qua phần tích hợp AI của nhà cung cấp máy chủ của chúng tôi) để soạn một đoạn tóm tắt ngắn: tiêu đề và chú thích đúng nguyên văn bạn đã viết, ngày tháng, thành phố và quốc gia như được lưu cùng kỷ niệm (ít hơn, hoặc không có, nếu bạn đặt vị trí của kỷ niệm ở mức hiển thị ít hơn), cùng số ảnh và số người được gắn thẻ. Tọa độ bản đồ, tên những người bạn gắn thẻ, chú thích của ảnh và bất cứ điều gì người khác viết không bao giờ được gửi. Những kỷ niệm bạn đặt là không nhắc lại, giữ riêng tư mãi mãi hoặc không dùng để cá nhân hóa không bao giờ được gửi. Bản nháp được đối chiếu với các thông tin đó, chỉ hiển thị cho bạn và không được Portava lưu lại trừ khi bạn chọn sử dụng. Bạn có thể tắt tính năng này bất cứ lúc nào.",
  control_DO_NOT_RESURFACE: "“Không nhắc lại kỷ niệm này nữa”",
  control_DO_NOT_INCLUDE_IN_RECAPS: "“Không đưa vào tổng kết”",
  control_KEEP_PRIVATE_FOREVER: "“Giữ riêng tư mãi mãi”",
  control_RETAIN_BUT_DO_NOT_PERSONALIZE: "“Không dùng để cá nhân hóa”",
  notSent: "Kỷ niệm này được đặt là {names}, nên không được gửi đến AI. Bạn có thể thay đổi điều đó trong phần cài đặt của kỷ niệm.",
  returningTo: "Trở lại {id}",
  travellingWith: "Đi cùng {id}",
};
