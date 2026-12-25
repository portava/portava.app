import type { confidence as en } from "../en/confidence.js";
import type { Translation } from "../../index.js";

export const confidence: Translation<typeof en> = {
  verified_live: "ยืนยันแบบสดแล้ว",
  community_reported: "ชุมชนรายงาน",
  historical: "ข้อมูลในอดีต",
  ai_inference: "AI อนุมาน",
  cantVerify: "ขณะนี้ไม่สามารถตรวจสอบสถานะแบบสดได้ จึงแสดงข้อมูลล่าสุดที่มีแทน",
  listingUnmatched: "ข้อมูลจาก Foursquare ที่เพิ่งดึงมา แต่ไม่ได้จับคู่กับสถานที่ใน Portava จึงไม่ถือว่ายืนยันแบบสด",
  listingMatched: "ตรงกับข้อมูลสดของ Foursquare (ชื่อเดียวกัน อยู่ห่างจากสถานที่นี้ไม่เกิน 150 m)",
  ticketListing: "ข้อมูลจาก Ticketmaster ที่เพิ่งดึงมา แต่ไม่ใช่อีเวนต์ของ Portava จึงไม่ถือว่ายืนยันแบบสด",
  columnCategory: "หมวด",
  columnCity: "เมือง",
  columnRating: "คะแนน",
};
