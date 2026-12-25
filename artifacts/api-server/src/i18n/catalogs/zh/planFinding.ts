import type { planFinding as en } from "../en/planFinding.js";
import type { Translation } from "../../index.js";

export const planFinding: Translation<typeof en> = {
  planOutsideStage: "这项计划的时间不在所属阶段的日期范围内。",
  planFarFromStage: "这项计划距离所属阶段的基准地点 {km} km。",
  samePlaceName: { other: "有 {count} 项计划都叫“{name}”，却指向 {places} 个不同的地点。" },
};
