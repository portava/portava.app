import type { compassChecks as en } from "../en/compassChecks.js";
import type { Translation } from "../../index.js";

export const compassChecks: Translation<typeof en> = {
  unknownHours: "開店・閉店時間は確認できませんでした。",
  unknownPrice: "入場料は確認できませんでした。",
  freeAdmission: "{name}は入場無料と掲載されています。",
  note: "正確性に関する注意：",
  live_claim_without_verified_source: "今回はリアルタイムの情報源を確認していません。上記の現在の状況に関する内容は、今確認したものではなく、最後にわかっている情報としてお読みください。",
  wait_time_without_source: "今回は待ち時間や行列の情報を取得できていないため、上記の待ち時間の数字は計測値ではありません。",
  crowd_claim_without_observation: "今回は混雑の情報を取得できていないため、上記の現在の混み具合に関する内容は計測値ではありません。",
  travel_duration_without_route: "今回はルートや移動時間の情報を取得できていないため、上記の移動時間は実際に計算したルートではなく推定です。",
  truth_class_not_qualified: "上記の場所のうち少なくとも1か所は、根拠が実際の観測ではありません（予測、推測、食い違う報告、古いデータ、または現在の根拠なし）。その場所の状況に関する上記の内容は、文中に断りがなくても、この点に注意してお読みください。",
};
