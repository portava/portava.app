import type { compassChecks as en } from "../en/compassChecks.js";
import type { Translation } from "../../index.js";

export const compassChecks: Translation<typeof en> = {
  unknownHours: "我无法核实开门或关门时间。",
  unknownPrice: "我无法核实门票价格。",
  freeAdmission: "{name} 标注为免费入场。",
  note: "准确性说明：",
  live_claim_without_verified_source: "本次回答没有实时核实过任何来源，因此上文关于当前情况的内容应视为最后已知的信息，而不是刚刚核实的信息。",
  wait_time_without_source: "本次回答没有任何工具返回等候或排队数据，因此上文的等候时间并非实测值。",
  crowd_claim_without_observation: "本次回答没有任何工具返回拥挤程度数据，因此上文关于某地现在有多繁忙的说法并非实测结果。",
  travel_duration_without_route: "本次回答没有任何工具返回路线或行程时间，因此上文的行程时间只是估计，并非按实际路线测得。",
  truth_class_not_qualified: "上文至少有一个地点的依据并非实际观察（而是预测、推断、相互矛盾的反馈、过时的数据，或目前没有依据），因此上文关于该地点状态的任何说法都应作此保留，即使句中没有说明。",
};
