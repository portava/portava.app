import type { passport as en } from "../en/passport.js";
import type { Translation } from "../../index.js";

export const passport: Translation<typeof en> = {
  home: "Không đi du lịch",
  travelingIn: "Đang du lịch · {city}",
  traveling: "Đang du lịch",
  exploring: "Đang khám phá",
  openToPlans: "Sẵn sàng tham gia",
  atEventIn: "Đang ở sự kiện · {city}",
  atEvent: "Đang ở sự kiện",
  withCrew: "Đang đi cùng nhóm",
  unavailable: "Không rảnh",
  noOverlap: "Chưa có điểm chung",
  someOverlap: "Có vài điểm chung",
  goodOverlap: "Khá hợp khi du lịch",
  strongOverlap: "Rất hợp khi du lịch",
  sameCity: "Cùng ở một thành phố",
  freeTonight: "Cùng rảnh tối nay",
  mutualFollows: { other: "Cùng theo dõi {count} người" },
  sharedCities: { other: "{count} thành phố chung" },
  sharedInterests: "Sở thích chung",
  tripsTogether: { other: "{count} chuyến đi cùng nhau" },
  sameDestination: "Cùng sắp đến một nơi",
  sharedMoments: { other: "{count} khoảnh khắc chung" },
  days: { other: "{count} ngày" },
};
