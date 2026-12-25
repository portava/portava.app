import type { nextStep as en } from "../en/nextStep.js";
import type { Translation } from "../../index.js";

export const nextStep: Translation<typeof en> = {
  overdue: "เลยกำหนด: {what}",
  decide: "ต้องตัดสินใจ: {question}",
  meetAt: "พบกันที่ {place}",
  leaveFor: "ออกเดินทางไป {plan}",
  underWay: "{plan} กำลังดำเนินอยู่",
  headBack: "เดินทางกลับแล้วบอกทุกคนว่าคุณถึงบ้านแล้ว",
};
