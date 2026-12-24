import type { planFinding as en } from "../en/planFinding.js";
import type { Translation } from "../../index.js";

export const planFinding: Translation<typeof en> = {
  planOutsideStage: "موعد هذه الخطة خارج تواريخ المرحلة التي تنتمي إليها.",
  planFarFromStage: "تبعد هذه الخطة {km} كم عن مكان مرحلتها.",
  samePlaceName: { zero: "\"{name}\": عدد الأماكن المختلفة بهذا الاسم {places}.", one: "\"{name}\": عدد الأماكن المختلفة بهذا الاسم {places}.", two: "خطتان باسم \"{name}\" تشيران إلى أماكن مختلفة، عددها {places}.", few: "{count} خطط باسم \"{name}\" تشير إلى أماكن مختلفة، عددها {places}.", many: "{count} خطة باسم \"{name}\" تشير إلى أماكن مختلفة، عددها {places}.", other: "{count} خطة باسم \"{name}\" تشير إلى أماكن مختلفة، عددها {places}." },
};
