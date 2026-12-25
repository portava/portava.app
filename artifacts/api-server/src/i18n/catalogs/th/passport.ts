import type { passport as en } from "../en/passport.js";
import type { Translation } from "../../index.js";

export const passport: Translation<typeof en> = {
  home: "ไม่ได้อยู่ระหว่างเดินทาง",
  travelingIn: "กำลังเดินทาง · {city}",
  traveling: "กำลังเดินทาง",
  exploring: "กำลังสำรวจ",
  openToPlans: "พร้อมรับคำชวน",
  atEventIn: "อยู่ที่อีเวนต์ · {city}",
  atEvent: "อยู่ที่อีเวนต์",
  withCrew: "อยู่กับทีม",
  unavailable: "ไม่ว่าง",
  noOverlap: "ยังไม่มีสิ่งที่ตรงกัน",
  someOverlap: "มีบางอย่างที่ตรงกัน",
  goodOverlap: "เข้ากันได้ดีเรื่องการเดินทาง",
  strongOverlap: "เข้ากันได้ดีมากเรื่องการเดินทาง",
  sameCity: "อยู่ในเมืองเดียวกัน",
  freeTonight: "ว่างคืนนี้ทั้งคู่",
  mutualFollows: { other: "ติดตามคนเดียวกัน {count} คน" },
  sharedCities: { other: "ไปเมืองเดียวกัน {count} เมือง" },
  sharedInterests: "ความสนใจที่ตรงกัน",
  tripsTogether: { other: "เคยไปทริปด้วยกัน {count} ทริป" },
  sameDestination: "กำลังไปที่เดียวกัน",
  sharedMoments: { other: "ช่วงเวลาร่วมกัน {count} รายการ" },
  days: { other: "{count} วัน" },
};
