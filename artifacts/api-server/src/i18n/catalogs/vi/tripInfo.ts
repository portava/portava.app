import type { tripInfo as en } from "../en/tripInfo.js";
import type { Translation } from "../../index.js";

export const tripInfo: Translation<typeof en> = {
  straightLine: "Thời gian di chuyển là mức tối thiểu tính theo đường chim bay, không phải tuyến đường thực. Lịch trình được cho là ổn vẫn có thể không kịp.",
  allRouted: "Thời gian di chuyển được ước tính theo tuyến đường vào giờ khởi hành. Lịch trình được cho là ổn vẫn có thể bị gián đoạn.",
  someRouted: "Một số thời gian di chuyển được ước tính theo tuyến đường; phần còn lại là mức tối thiểu theo đường chim bay. Lịch trình được cho là ổn vẫn có thể không kịp.",
  emergencyNumbers: "Hãy kiểm tra lại số khẩn cấp khi đến nơi — số có thể khác nhau tùy vùng và có thể thay đổi.",
  entryRules: "Quy định nhập cảnh và thị thực có thể thay đổi mà không báo trước. Portava hiển thị dữ liệu chọn lọc kèm ngày kiểm tra gần nhất — luôn xác nhận với nguồn chính thức của chính phủ trước khi đi.",
  addLanding: "Hãy thêm vé máy bay có giờ hạ cánh để bảng đến nơi hiển thị thông tin.",
  reviewDraft: "Hãy xem lại và xác nhận để tạo chuyến đi này.",
  privatePlan: "Kế hoạch riêng tư",
  planNotLoaded: "Chưa tải được kế hoạch",
  beforeTrip: "Trước chuyến đi",
  afterTrip: "Sau chuyến đi",
  tripDay: "Ngày {number}",
  madeItTo: "Bạn có đến {plan} không?",
  madeItToThatPlan: "Bạn có thực hiện được kế hoạch đó không?",
  fromSuggestion: "Từ một gợi ý: {why}",
  fromIdeas: "Được thêm từ các ý tưởng cho thời gian rảnh của bạn.",
};
