import type { compassChecks as en } from "../en/compassChecks.js";
import type { Translation } from "../../index.js";

export const compassChecks: Translation<typeof en> = {
  unknownHours: "Tôi chưa xác minh được giờ mở hoặc đóng cửa.",
  unknownPrice: "Tôi chưa xác minh được giá vé vào cửa.",
  freeAdmission: "{name} được niêm yết là vào cửa miễn phí.",
  note: "Lưu ý về độ chính xác:",
  live_claim_without_verified_source: "lần này chưa có nguồn nào được kiểm tra trực tiếp, nên hãy coi những gì nói ở trên về tình hình hiện tại là thông tin gần nhất chứ không phải vừa kiểm tra.",
  wait_time_without_source: "lần này không có số liệu nào về thời gian chờ, nên thời gian chờ nói ở trên không phải là số đo thực tế.",
  crowd_claim_without_observation: "lần này không có số liệu nào về lượng khách, nên những gì nói ở trên về mức độ đông không phải là số đo thực tế.",
  travel_duration_without_route: "lần này không có tuyến đường hay thời gian di chuyển nào được tính, nên thời gian đi lại nói ở trên chỉ là ước tính.",
  truth_class_not_qualified: "thông tin về ít nhất một địa điểm ở trên không phải là quan sát trực tiếp (mà là dự đoán, suy luận, báo cáo trái ngược, dữ liệu cũ hoặc chưa có bằng chứng hiện tại), nên hãy hiểu tình trạng nói ở trên theo đúng mức đó.",
};
