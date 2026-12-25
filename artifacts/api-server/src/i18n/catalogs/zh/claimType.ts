import type { claimType as en } from "../en/claimType.js";
import type { Translation } from "../../index.js";

export const claimType: Translation<typeof en> = {
  crowd_level: "拥挤程度",
  crowd_trajectory: "人流趋势",
  crowd_mix: "人群构成",
  crowd_direction: "人流方向",
  crowd: "拥挤程度",
  queue_wait: "排队时间",
  service_wait: "服务等候时间",
  access_walk_in: "是否可免预约进入",
  access_reservation: "预订情况",
  access_dress: "着装要求",
  price_cover: "入场费",
  price: "价格",
  music_current: "正在播放的音乐",
  inventory_status: "供应情况",
  transit_condition: "交通状况",
  experience_next_move: "大家接下来去哪里",
  vibe_state: "氛围",
  vibe: "氛围",
  event_status: "活动状态",
  closure_state: "是否营业",
  structural: "地点基本信息",
};
