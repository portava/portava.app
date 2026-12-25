import type { claimType as en } from "../en/claimType.js";
import type { Translation } from "../../index.js";

export const claimType: Translation<typeof en> = {
  crowd_level: "ความหนาแน่นของผู้คน",
  crowd_trajectory: "แนวโน้มความหนาแน่นของผู้คน",
  crowd_mix: "กลุ่มคนที่มา",
  crowd_direction: "ทิศทางการเคลื่อนตัวของผู้คน",
  crowd: "ความหนาแน่นของผู้คน",
  queue_wait: "เวลารอคิว",
  service_wait: "เวลารอบริการ",
  access_walk_in: "การรับลูกค้าที่ไม่ได้จอง",
  access_reservation: "การจอง",
  access_dress: "กฎการแต่งกาย",
  price_cover: "ค่าเข้า",
  price: "ราคา",
  music_current: "เพลงที่เปิดอยู่",
  inventory_status: "สินค้าที่มีเหลือ",
  transit_condition: "สภาพการเดินทาง",
  experience_next_move: "ที่ที่คนไปต่อ",
  vibe_state: "บรรยากาศ",
  vibe: "บรรยากาศ",
  event_status: "สถานะของอีเวนต์",
  closure_state: "สถานะเปิดหรือปิด",
  structural: "ข้อมูลพื้นฐานของสถานที่",
};
