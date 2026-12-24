import type { inputLive as en } from "../en/inputLive.js";
import type { Translation } from "../../index.js";

export const inputLive: Translation<typeof en> = {
  pickingUp: "Bắt đầu đông",
  gettingBusier: "Đang đông dần",
  atBusiest: "Đang đông nhất",
  steady: "Vẫn ổn định",
  windingDown: "Đang vắng dần",
  thinningOut: "Khách đang thưa dần",
  movingOn: "Mọi người đang chuyển đi nơi khác",
  veryQuiet: "Hiện rất vắng",
  quiet: "Hiện đang vắng",
  moderate: "Đông vừa phải",
  busy: "Hiện đang đông",
  packed: "Hiện đang chật kín",
  confirmed: "Vừa được xác nhận",
  justNow: "Vừa cập nhật",
  minutesAgo: "Cập nhật {minutes} trước",
  hoursAgo: "Cập nhật {hours} trước",
  daysAgo: "Cập nhật {days} trước",
};
