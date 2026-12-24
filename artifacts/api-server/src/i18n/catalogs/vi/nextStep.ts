import type { nextStep as en } from "../en/nextStep.js";
import type { Translation } from "../../index.js";

export const nextStep: Translation<typeof en> = {
  overdue: "Quá hạn: {what}",
  decide: "Cần quyết định: {question}",
  meetAt: "Gặp nhau tại {place}",
  leaveFor: "Khởi hành đến {plan}",
  underWay: "{plan} đang diễn ra",
  headBack: "Về nhà và báo cho mọi người biết bạn đã về",
};
