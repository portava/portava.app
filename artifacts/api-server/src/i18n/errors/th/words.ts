import type { Words } from "../translate.js";

/**
 * Words of ours that stand in a refusal as a value: the state of an event, a category, a field. The list has the name
 * of the value in the sentences, and each word as the server writes it. Machine-made, like the sentences.
 * A state is a whole predicate or noun, so it fits behind สถานะ, behind a noun and inside “…”.
 */
export const words: Words = {
  inviteStatus: { accepted: "ตอบรับแล้ว", declined: "ปฏิเสธแล้ว", cancelled: "ยกเลิกแล้ว", expired: "หมดอายุแล้ว" },
  requestStatus: { accepted: "ตอบรับแล้ว", approved: "อนุมัติแล้ว", declined: "ปฏิเสธแล้ว", cancelled: "ยกเลิกแล้ว", expired: "หมดอายุแล้ว" },
  offerStatus: { accepted: "ตอบรับแล้ว", declined: "ปฏิเสธแล้ว", withdrawn: "ถอนแล้ว", expired: "หมดอายุแล้ว" },
  layoverStatus: { completed: "เสร็จสิ้นแล้ว", cancelled: "สิ้นสุดก่อนเวลา", expired: "หมดเวลาแล้ว" },
  tripRole: { owner: "เจ้าของทริป", co_host: "ผู้จัดร่วม", member: "สมาชิก", viewer: "ผู้ดูอย่างเดียว" },
  tripStatus: {
    draft: "ฉบับร่าง", planning: "กำลังวางแผน", upcoming: "กำลังจะมาถึง", active: "กำลังดำเนินอยู่", completed: "เสร็จสิ้นแล้ว", cancelled: "ยกเลิกแล้ว",
    archived: "เก็บถาวรแล้ว", finished: "สิ้นสุดแล้ว", "something else": "สถานะอื่น",
  },
  planStatus: {
    draft: "ฉบับร่าง", proposed: "เสนอแล้ว", tentative: "ยังไม่แน่นอน", confirmed: "ยืนยันแล้ว", in_progress: "กำลังดำเนินอยู่", done: "ทำแล้ว", moved: "เลื่อนแล้ว",
    cancelled: "ยกเลิกแล้ว", skipped: "ข้ามแล้ว", finished: "สิ้นสุดแล้ว", "something else": "สถานะอื่น",
  },
  routeStatus: { draft: "ฉบับร่าง", active: "กำลังใช้งาน", completed: "เสร็จสิ้นแล้ว", cancelled: "ยกเลิกแล้ว" },
  eventState: {
    draft: "ฉบับร่าง", open: "เปิดรับ", full: "เต็มแล้ว", waitlist: "เปิดรับรายชื่อรอ", started: "กำลังจัดอยู่", completed: "สิ้นสุดแล้ว", cancelled: "ยกเลิกแล้ว",
    archived: "เก็บถาวรแล้ว",
  },
  bookingStatus: {
    pending: "รอดำเนินการ", requested: "ส่งคำขอแล้ว", confirmed: "ยืนยันแล้ว", scheduled: "กำหนดเวลาแล้ว", in_progress: "กำลังดำเนินอยู่", completed: "เสร็จสิ้นแล้ว",
    completed_pending_traveler_confirmation: "รอนักเดินทางยืนยัน", cancelled: "ยกเลิกแล้ว", cancelled_by_traveler: "นักเดินทางยกเลิก",
    cancelled_by_buddy: "บัดดี้ยกเลิก", declined: "ปฏิเสธแล้ว", expired: "หมดอายุแล้ว", disputed: "มีข้อพิพาท", no_show_pending: "กำลังตรวจสอบการไม่มาตามนัด",
  },
  buddyStatus: { draft: "ฉบับร่าง", pending: "รอตรวจสอบ", active: "ใช้งานอยู่", paused: "หยุดชั่วคราว", rejected: "ไม่ผ่านการอนุมัติ", suspended: "ถูกระงับ" },
  storyState: { active: "แสดงอยู่", expired: "หมดอายุแล้ว", saved: "บันทึกแล้ว", deleted: "ลบแล้ว", removed: "ถูกนำออกแล้ว" },
  memoryState: {
    candidate: "ฉบับร่าง", confirmed: "ยืนยันแล้ว", active: "โพสต์แล้ว", archived: "เก็บถาวรแล้ว", rejected: "ถูกปฏิเสธ", merged: "รวมแล้ว", deleted: "ลบแล้ว",
    finished: "สิ้นสุดแล้ว",
  },
  postStatus: { published: "โพสต์แล้ว", canceled: "ยกเลิกแล้ว", expired: "หมดอายุแล้ว" },
  mediaKind: { image: "รูปภาพ", video: "วิดีโอ" },
  feed: { for_you: "“สำหรับคุณ”", following: "“กำลังติดตาม”" },
  buddyCategory: {
    arrival: "ช่วยเหลือเมื่อมาถึง", city: "เที่ยวในเมือง", nightlife: "เที่ยวกลางคืน", language: "ช่วยเรื่องภาษา", content: "คอนเทนต์", food: "อาหาร",
    nature: "ธรรมชาติ", culture: "วัฒนธรรม", adventure: "ผจญภัย", shopping: "ช้อปปิ้ง", wellness: "การดูแลสุขภาพ", other: "อื่นๆ", layover: "แวะต่อเครื่อง",
    group: "กลุ่ม",
  },
  supportCategory: {
    cash_dispute: "ข้อโต้แย้งเรื่องเงินสด", refund_request: "คำขอคืนเงิน", buddy_no_show: "บัดดี้ไม่มาตามนัด", traveler_no_show: "นักเดินทางไม่มาตามนัด",
    venue_scam: "การหลอกลวงเกี่ยวกับสถานที่", off_app_payment: "การจ่ายเงินนอกแอป", route_changed: "การเปลี่ยนเส้นทาง", fake_profile: "โปรไฟล์ปลอม", other: "อื่นๆ",
  },
  changeField: { date: "วันที่", start_time: "เวลาเริ่ม", duration_h: "ระยะเวลา", service: "บริการ", price_usd: "ราคา" },
  /** The parts of a trip that are read one by one. */
  tripPart: {
    stages: "ช่วงต่างๆ", legs: "เที่ยวเดินทาง", commitments: "นัดหมายที่กำหนดไว้", "plan items": "รายการในแผน", outcomes: "ผลลัพธ์", goals: "เป้าหมาย",
    "decision tasks": "เรื่องที่ต้องตัดสินใจ", proposals: "ข้อเสนอ", "proposal votes": "คะแนนโหวตของข้อเสนอ", risks: "ความเสี่ยง",
  },
  /** For whom an event is. */
  eventAudience: { circle: "แวดวง", trip: "ทริป" },
  checkpointStatus: { open: "เปิดอยู่", met: "พบกันแล้ว", cancelled: "ยกเลิกแล้ว" },
  flightTime: {
    arrivalLocal: "เวลาถึง", departureLocal: "เวลาออกเดินทาง", boardingLocal: "เวลาขึ้นเครื่อง", newDepartureLocal: "เวลาออกเดินทางใหม่",
    newBoardingLocal: "เวลาขึ้นเครื่องใหม่", estimatedDepartureAt: "เวลาออกเดินทางโดยประมาณ", estimatedArrivalAt: "เวลาถึงโดยประมาณ",
  },
  /** What the owner set for a Memory, with the quotation marks the sentence has. */
  memorySettings: {
    "“Do not bring this up again”": "“ไม่ต้องนำกลับมาแสดงอีก”", "“Don't include in recaps”": "“ไม่ใส่ในสรุปการเดินทาง”", "“Keep private forever”": "“เก็บเป็นส่วนตัวตลอดไป”",
    "“Don't use for personalization”": "“ไม่ใช้ปรับให้เหมาะกับฉัน”",
  },
  zones: { "{zone} time": "เวลาของ {zone}", "the time of a place whose time zone we do not know": "เวลาของสถานที่ที่เราไม่ทราบเขตเวลา" },
};
