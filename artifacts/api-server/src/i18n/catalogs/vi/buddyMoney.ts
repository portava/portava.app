import type { buddyMoney as en } from "../en/buddyMoney.js";
import type { Translation } from "../../index.js";

export const buddyMoney: Translation<typeof en> = {
  nothingCollected: "Chưa thu khoản thanh toán nào: tính năng thu tiền trong ứng dụng chưa được kết nối, nên mọi tổng số tiền đã thu đều là 0.",
  someCollected: "Lượt đặt được thanh toán trong ứng dụng hiển thị số tiền đã ghi có cho bạn, sau khi trừ hoa hồng, hoàn tiền và tranh chấp. Các lượt đặt khác và mức phí hiển thị chỉ là ước tính.",
  allEstimates: "Mọi con số đều là ước tính.",
  cashNotCharged: "Phần tiền mặt còn lại được theo dõi nhưng không thu qua ứng dụng.",
  payoutsNotConnected: "Hệ thống chi trả chưa được kết nối.",
  notPaidOut: "Ước tính — chưa được chi trả",
  credited: "Đã thanh toán trong ứng dụng — ghi có sau khi trừ hoa hồng, hoàn tiền và tranh chấp",
  taxNote: "Chưa có giấy tờ thuế. Vui lòng tự lưu hồ sơ thu nhập của bạn để khai thuế. Tính năng tổng hợp thuế được dự kiến cho một phiên bản sau.",
  service: "Giá dịch vụ",
  tip: "Tiền tip (100% cho bạn đồng hành của bạn, nền tảng không thu hoa hồng)",
  tax: "Thuế",
  total: "Tổng số tiền thu ngay",
  commission: "Hoa hồng của Portava ({rate} giá dịch vụ, trích từ giá đó — không cộng thêm vào tổng của bạn)",
  buddyReceives: "Bạn đồng hành của bạn nhận được (giá dịch vụ sau hoa hồng, cộng tiền tip nếu có)",
  refundPolicy: "Hoàn tiền toàn bộ nếu bạn đồng hành của bạn hủy, dịch vụ không khả dụng, một báo cáo an toàn được xác nhận là đúng, hoặc bạn hủy trước khi dịch vụ bắt đầu. Sau khi dịch vụ bắt đầu, hãy liên hệ bộ phận hỗ trợ. Khi được hoàn tiền, các khoản phí được hoàn cùng với khoản thanh toán.",
  paymentSubmitted: "Đã gửi thanh toán. Lượt đặt của bạn được đánh dấu là đã thanh toán khi nhà cung cấp dịch vụ thanh toán xác nhận.",
  bankConfirms: "Ngân hàng của bạn vẫn phải xác nhận khoản thanh toán bạn đã bắt đầu trước đó, bằng thẻ bạn đã dùng lúc ấy. Thẻ bạn vừa chọn sẽ không được dùng.",
  refundIssued: "Đã gửi lệnh hoàn tiền. Khoản hoàn chỉ hoàn tất khi nhà cung cấp dịch vụ thanh toán xác nhận.",
  refundIssuedBefore: "Khoản hoàn tiền này đã được thực hiện trước đó.",
  refundAskedBefore: "Khoản hoàn tiền này đã được yêu cầu trước đó. Khoản hoàn chỉ hoàn tất khi nhà cung cấp dịch vụ thanh toán xác nhận.",
  pendingCancelled: "Khoản thanh toán đang chờ đã bị hủy. Bạn không bị thu tiền.",
  pendingCancelledOtherStays: "Khoản thanh toán đang chờ đã bị hủy và chưa bị thu. Những gì đã thanh toán trước đó không thay đổi.",
  stillOpen: "Một lần thanh toán khác cho lượt đặt này vẫn đang mở ở nhà cung cấp dịch vụ thanh toán và vẫn có thể được thực hiện. Hãy yêu cầu lại sau ít phút để hủy.",
  nothingToAsk: "Hiện không cần yêu cầu gì thêm.",
};
