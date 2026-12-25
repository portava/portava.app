import type { claimType as en } from "../en/claimType.js";
import type { Translation } from "../../index.js";

export const claimType: Translation<typeof en> = {
  crowd_level: "混雑度",
  crowd_trajectory: "混雑の推移",
  crowd_mix: "客層",
  crowd_direction: "人の流れの向き",
  crowd: "混雑度",
  queue_wait: "行列の待ち時間",
  service_wait: "提供までの待ち時間",
  access_walk_in: "予約なしの入店",
  access_reservation: "予約",
  access_dress: "服装規定",
  price_cover: "入場料",
  price: "料金",
  music_current: "流れている音楽",
  inventory_status: "在庫状況",
  transit_condition: "交通状況",
  experience_next_move: "次の行き先",
  vibe_state: "雰囲気",
  vibe: "雰囲気",
  event_status: "イベントの状況",
  closure_state: "営業状況",
  structural: "場所の基本情報",
};
