import type { inputPaste as en } from "../en/inputPaste.js";
import type { Translation } from "../../index.js";

export const inputPaste: Translation<typeof en> = {
  coordinates: "พิกัดที่วาง",
  mapLink: "ลิงก์แผนที่",
  line: "บรรทัดที่วาง",
  eventLink: "ลิงก์อีเวนต์",
  shortMapLink: "ลิงก์แผนที่แบบย่อ",
  link: "ลิงก์",
  flight: "รายละเอียดเที่ยวบิน",
  hotel: "การจองโรงแรม",
  event: "อีเวนต์: {title}",
  shortLinkUnread: "อ่านลิงก์แผนที่แบบย่อไม่ได้ เปิดลิงก์แล้วคัดลอกที่อยู่เต็มจากเบราว์เซอร์",
  otherLinkUnread: "ลิงก์นี้ไม่ได้มาจากแผนที่ที่เราอ่านได้ (Google Maps, Apple Maps, OpenStreetMap)",
  flightNotPlace: "เพิ่มรายละเอียดเที่ยวบินเป็นสถานที่ไม่ได้ ให้เพิ่มเมืองปลายทางแทน",
  bookingWithoutPlace: "เราไม่พบชื่อหรือที่อยู่ของที่พักในการจองนี้",
  noAnswer: "เราไม่สามารถตรวจสอบรายการนี้ได้ เพราะบริการค้นหาสถานที่ไม่ตอบกลับ",
  lookupFailed: "เราไม่สามารถตรวจสอบรายการนี้ได้ เพราะบริการค้นหาสถานที่ทำงานไม่สำเร็จ",
  pointUnnamed: "เราไม่สามารถระบุชื่อของจุดนี้ได้ เพราะบริการค้นหาสถานที่ไม่ตอบกลับ",
  unchecked: "เราไม่สามารถตรวจสอบรายการนี้ได้",
  eventUnchecked: "เราไม่สามารถตรวจสอบลิงก์อีเวนต์นี้ได้",
};
