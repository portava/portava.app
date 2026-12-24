import type { memoryClaim as en } from "../en/memoryClaim.js";
import type { Translation } from "../../index.js";

export const memoryClaim: Translation<typeof en> = {
  placeAndDate: "Đã ghi lại: \"{title}\" — {place}, ngày {date}.",
  placeOnly: "Đã ghi lại: \"{title}\" — {place}. Không có ngày.",
  dateOnly: "Đã ghi lại: \"{title}\" — ngày {date}. Không có địa điểm.",
  dateHiddenPlace: "Đã ghi lại: \"{title}\" — ngày {date}. Địa điểm không được chia sẻ với bạn.",
  hiddenPlace: "Đã ghi lại: \"{title}\". Không có ngày. Địa điểm không được chia sẻ với bạn.",
  neither: "Đã ghi lại: \"{title}\". Không có địa điểm và ngày.",
  untitled: "một kỷ niệm chưa đặt tên",
};
