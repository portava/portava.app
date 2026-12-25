import type { checkIn as en } from "../en/checkIn.js";
import type { Translation } from "../../index.js";

export const checkIn: Translation<typeof en> = {
  waitlisted: "อีเวนต์เต็มแล้ว เราเพิ่มคุณในรายชื่อรอแล้ว",
  alreadyWaitlisted: "คุณอยู่ในรายชื่อรอแล้ว",
  reported: "ส่งรายงานแล้ว",
  closedEvent: "อีเวนต์ที่คุณเข้าดูไม่ได้",
  revealAfterAcceptance: "จะเปิดเผยจุดนัดเจอที่แน่นอนหลังจากได้รับการตอบรับ",
  revealByHost: "จะแชร์ตำแหน่งที่แน่นอนเมื่อผู้จัดเปิดเผย",
  exactShared: "แชร์ตำแหน่งที่แน่นอนแล้ว",
  checkedInLate: "คุณเช็กอินแล้ว (บันทึกว่ามาสาย)",
  checkedIn: "คุณเช็กอินแล้ว! 🎉",
  noGeofence: "ยังไม่ได้ตั้งค่าพื้นที่เช็กอิน",
  not_checked_in: "ยังไม่ได้เช็กอิน",
  on_the_way: "กำลังเดินทาง",
  nearby: "อยู่ใกล้ๆ",
  arrived: "มาถึงแล้ว",
  late: "มาถึงแล้ว (สาย)",
  no_show: "ไม่มาตามนัด",
  left: "ออกไปแล้ว",
  unknown: "ไม่ทราบ",
  notShared: "ยังไม่ได้แชร์",
  seenLongAgo: "พบล่าสุดเมื่อนานมาแล้ว",
  justNow: "เมื่อสักครู่",
  minutesAgo: { other: "{count} นาทีที่แล้ว" },
  hoursAgo: { other: "{count} ชั่วโมงที่แล้ว" },
  overADayAgo: "มากกว่าหนึ่งวันที่แล้ว",
};
