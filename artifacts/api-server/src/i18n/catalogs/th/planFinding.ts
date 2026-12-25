import type { planFinding as en } from "../en/planFinding.js";
import type { Translation } from "../../index.js";

export const planFinding: Translation<typeof en> = {
  planOutsideStage: "แผนนี้กำหนดไว้นอกวันที่ของช่วงทริปที่แผนนี้อยู่",
  planFarFromStage: "แผนนี้อยู่ห่างจากสถานที่หลักของช่วงทริป {km} km",
  samePlaceName: { other: "มีแผน {count} รายการชื่อ “{name}” แต่ชี้ไปยังสถานที่ต่างกัน {places} แห่ง" },
};
