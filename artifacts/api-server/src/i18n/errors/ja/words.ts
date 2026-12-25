import type { Words } from "../translate.js";

/**
 * Words of ours that stand in a refusal as a value: the state of an event, a category, a field. The list has the name
 * of the value in the sentences, and each word as the server writes it. Machine-made, like the sentences.
 * States and nouns stand bare: the sentence puts 「…」, or a noun of its own, around them.
 */
export const words: Words = {
  inviteStatus: { accepted: "承諾済み", declined: "辞退済み", cancelled: "キャンセル済み", expired: "期限切れ" },
  requestStatus: { accepted: "承諾済み", approved: "承認済み", declined: "却下済み", cancelled: "キャンセル済み", expired: "期限切れ" },
  offerStatus: { accepted: "承諾済み", declined: "辞退済み", withdrawn: "取り下げ済み", expired: "期限切れ" },
  layoverStatus: { completed: "完了", cancelled: "予定より早く終了", expired: "時間切れ" },
  tripRole: { owner: "旅行のオーナー", co_host: "共同ホスト", member: "メンバー", viewer: "閲覧のみ" },
  tripStatus: {
    draft: "下書き", planning: "計画中", upcoming: "予定", active: "進行中", completed: "完了", cancelled: "キャンセル済み", archived: "アーカイブ済み", finished: "終了",
    "something else": "その他の状態",
  },
  planStatus: {
    draft: "下書き", proposed: "提案済み", tentative: "仮", confirmed: "確定", in_progress: "進行中", done: "完了", moved: "日程変更済み", cancelled: "キャンセル済み", skipped: "スキップ済み",
    finished: "終了", "something else": "その他の状態",
  },
  routeStatus: { draft: "下書き", active: "使用中", completed: "完了", cancelled: "キャンセル済み" },
  eventState: { draft: "下書き", open: "受付中", full: "満員", waitlist: "キャンセル待ち受付中", started: "開催中", completed: "終了", cancelled: "中止", archived: "アーカイブ済み" },
  bookingStatus: {
    pending: "保留中", requested: "リクエスト済み", confirmed: "確定", scheduled: "予定済み", in_progress: "進行中", completed: "完了", completed_pending_traveler_confirmation: "旅行者の確認待ち",
    cancelled: "キャンセル済み", cancelled_by_traveler: "旅行者によるキャンセル", cancelled_by_buddy: "バディによるキャンセル", declined: "辞退済み", expired: "期限切れ", disputed: "異議申し立て中",
    no_show_pending: "無断欠席の確認中",
  },
  buddyStatus: { draft: "下書き", pending: "審査中", active: "有効", paused: "一時停止中", rejected: "却下済み", suspended: "利用停止中" },
  storyState: { active: "公開中", expired: "期限切れ", saved: "保存済み", deleted: "削除済み", removed: "公開停止" },
  memoryState: { candidate: "下書き", confirmed: "確認済み", active: "投稿済み", archived: "アーカイブ済み", rejected: "却下済み", merged: "統合済み", deleted: "削除済み", finished: "終了" },
  postStatus: { published: "投稿済み", canceled: "キャンセル済み", expired: "期限切れ" },
  mediaKind: { image: "画像", video: "動画" },
  feed: { for_you: "「おすすめ」", following: "「フォロー中」" },
  buddyCategory: {
    arrival: "到着サポート", city: "街歩き", nightlife: "ナイトライフ", language: "言語サポート", content: "写真・動画撮影", food: "グルメ", nature: "自然", culture: "文化", adventure: "アドベンチャー",
    shopping: "ショッピング", wellness: "ウェルネス", other: "その他", layover: "乗り継ぎ", group: "グループ",
  },
  supportCategory: {
    cash_dispute: "現金に関するトラブル", refund_request: "返金リクエスト", buddy_no_show: "バディの無断欠席", traveler_no_show: "旅行者の無断欠席", venue_scam: "店舗での詐欺", off_app_payment: "アプリ外での支払い",
    route_changed: "ルートの変更", fake_profile: "偽のプロフィール", other: "その他",
  },
  changeField: { date: "日付", start_time: "開始時刻", duration_h: "所要時間", service: "サービス", price_usd: "料金" },
  /** The parts of a trip that are read one by one. */
  tripPart: {
    stages: "区間", legs: "移動", commitments: "決まった予定", "plan items": "予定の項目", outcomes: "結果", goals: "目標", "decision tasks": "未決定の事項", proposals: "提案",
    "proposal votes": "提案への投票", risks: "リスク",
  },
  /** For whom an event is. */
  eventAudience: { circle: "サークル", trip: "旅行" },
  checkpointStatus: { open: "待機中", met: "合流済み", cancelled: "キャンセル済み" },
  flightTime: {
    arrivalLocal: "到着時刻", departureLocal: "出発時刻", boardingLocal: "搭乗時刻", newDepartureLocal: "新しい出発時刻", newBoardingLocal: "新しい搭乗時刻", estimatedDepartureAt: "出発見込み時刻",
    estimatedArrivalAt: "到着見込み時刻",
  },
  /** What the owner set for a Memory, with the quotation marks the sentence has. */
  memorySettings: {
    "“Do not bring this up again”": "「この思い出を今後は自動で表示しない」", "“Don't include in recaps”": "「ふりかえりに含めない」", "“Keep private forever”": "「ずっと非公開にする」",
    "“Don't use for personalization”": "「パーソナライズに使用しない」",
  },
  zones: { "{zone} time": "{zone}の時間", "the time of a place whose time zone we do not know": "タイムゾーンが不明な場所の時間" },
};
