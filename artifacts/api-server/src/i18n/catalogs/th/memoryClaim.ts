import type { memoryClaim as en } from "../en/memoryClaim.js";
import type { Translation } from "../../index.js";

export const memoryClaim: Translation<typeof en> = {
  placeAndDate: "บันทึกไว้: “{title}” ที่ {place} เมื่อ {date}",
  placeOnly: "บันทึกไว้: “{title}” ที่ {place} ไม่มีการบันทึกวันที่",
  dateOnly: "บันทึกไว้: “{title}” เมื่อ {date} ไม่มีการบันทึกสถานที่",
  dateHiddenPlace: "บันทึกไว้: “{title}” เมื่อ {date} ไม่ได้แชร์สถานที่กับคุณ",
  hiddenPlace: "บันทึกไว้: “{title}” ไม่มีการบันทึกวันที่ และไม่ได้แชร์สถานที่กับคุณ",
  neither: "บันทึกไว้: “{title}” ไม่มีการบันทึกทั้งสถานที่และวันที่",
  untitled: "ความทรงจำที่ยังไม่มีชื่อ",
};
