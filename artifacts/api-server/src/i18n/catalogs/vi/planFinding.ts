import type { planFinding as en } from "../en/planFinding.js";
import type { Translation } from "../../index.js";

export const planFinding: Translation<typeof en> = {
  planOutsideStage: "Kế hoạch này nằm ngoài những ngày của chặng mà nó thuộc về.",
  planFarFromStage: "Kế hoạch này cách địa điểm chính của chặng {km} km.",
  samePlaceName: { other: "{count} kế hoạch cùng có tên \"{name}\" nhưng trỏ đến {places} địa điểm khác nhau." },
};
