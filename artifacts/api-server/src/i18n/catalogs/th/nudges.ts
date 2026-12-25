import type { nudges as en } from "../en/nudges.js";
import type { Translation } from "../../index.js";

export const nudges: Translation<typeof en> = {
  closedReminderTitle: "การเตือนเกี่ยวกับอีเวนต์ที่บันทึกไว้",
  closedReminderBody: "ขณะนี้ดูรายละเอียดไม่ได้",
  layoverChangedTitle: "ตัวเลือกในการแวะต่อเครื่องของคุณเปลี่ยนไป",
  layoverMovedTitle: "ช่วงเวลาแวะต่อเครื่องของคุณเปลี่ยนไป",
  layoverVerdict: "ผลประเมินว่าออกนอกสนามบินได้หรือไม่เปลี่ยนไป",
  layoverReturnState: "ความเร่งด่วนในการกลับเปลี่ยนไป",
  layoverTier: "ระดับการแวะต่อเครื่องเปลี่ยนไป",
  layoverOptionsLost: { other: "ตัวเลือกในแผน {count} รายการไม่ทันเวลาแล้ว" },
  layoverOptionsGained: { other: "มีตัวเลือกใหม่ที่ทันเวลา {count} รายการ" },
  layoverUsableTime: { other: "เวลาที่ใช้ได้เปลี่ยนไป {count} นาที" },
  layoverDeadline: { other: "กำหนดเวลากลับเปลี่ยนไป {count} นาที" },
  layoverReasonCodes: "เหตุผลใหม่: {codes}",
};
