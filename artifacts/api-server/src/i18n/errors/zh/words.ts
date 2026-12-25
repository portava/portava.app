import type { Words } from "../translate.js";

/**
 * Words of ours that stand in a refusal as a value: the state of an event, a category, a field. The list has the name
 * of the value in the sentences, and each word as the server writes it. Machine-made, like the sentences.
 * States and nouns stand bare: the sentence puts “…”状态, or a noun of its own, behind them.
 */
export const words: Words = {
  inviteStatus: { accepted: "已接受", declined: "已拒绝", cancelled: "已取消", expired: "已过期" },
  requestStatus: { accepted: "已接受", approved: "已批准", declined: "已拒绝", cancelled: "已取消", expired: "已过期" },
  offerStatus: { accepted: "已接受", declined: "已拒绝", withdrawn: "已撤回", expired: "已过期" },
  layoverStatus: { completed: "已完成", cancelled: "已取消", expired: "已结束" },
  tripRole: { owner: "旅行所有者", co_host: "联合主办人", member: "成员", viewer: "仅可查看的成员" },
  tripStatus: {
    draft: "草稿", planning: "计划中", upcoming: "即将开始", active: "进行中", completed: "已完成", cancelled: "已取消", archived: "已归档", finished: "已结束", "something else": "其他",
  },
  planStatus: {
    draft: "草稿", proposed: "已提议", tentative: "待定", confirmed: "已确定", in_progress: "进行中", done: "已完成", moved: "已改期", cancelled: "已取消", skipped: "已跳过",
    finished: "已结束", "something else": "其他",
  },
  routeStatus: { draft: "草稿", active: "使用中", completed: "已完成", cancelled: "已取消" },
  eventState: { draft: "草稿", open: "报名中", full: "已满员", waitlist: "候补报名中", started: "进行中", completed: "已结束", cancelled: "已取消", archived: "已归档" },
  bookingStatus: {
    pending: "待处理", requested: "已请求", confirmed: "已确认", scheduled: "已安排", in_progress: "进行中", completed: "已完成", completed_pending_traveler_confirmation: "待旅行者确认",
    cancelled: "已取消", cancelled_by_traveler: "旅行者已取消", cancelled_by_buddy: "旅伴已取消", declined: "已拒绝", expired: "已过期", disputed: "存在争议", no_show_pending: "未到场核实中",
  },
  buddyStatus: { draft: "草稿", pending: "审核中", active: "已启用", paused: "已暂停", rejected: "已拒绝", suspended: "已被暂停使用" },
  storyState: { active: "展示中", expired: "已过期", saved: "已保存", deleted: "已删除", removed: "已被移除" },
  memoryState: {
    candidate: "草稿", confirmed: "已确认", active: "已发布", archived: "已归档", rejected: "已拒绝", merged: "已合并", deleted: "已删除", finished: "已结束",
  },
  postStatus: { published: "已发布", canceled: "已取消", expired: "已过期" },
  mediaKind: { image: "图片", video: "视频" },
  feed: { for_you: "“为你推荐”", following: "“关注”" },
  buddyCategory: {
    arrival: "抵达协助", city: "城市游览", nightlife: "夜生活", language: "语言协助", content: "拍照摄像", food: "美食", nature: "自然", culture: "文化", adventure: "探险",
    shopping: "购物", wellness: "养生", other: "其他", layover: "中转", group: "团体",
  },
  supportCategory: {
    cash_dispute: "现金争议", refund_request: "退款申请", buddy_no_show: "旅伴未到场", traveler_no_show: "旅行者未到场", venue_scam: "场所诈骗",
    off_app_payment: "应用外付款", route_changed: "路线变更", fake_profile: "虚假资料", other: "其他",
  },
  changeField: { date: "日期", start_time: "开始时间", duration_h: "时长", service: "服务", price_usd: "价格" },
  /** What only the person who added a private plan can change. */
  planField: { title: "标题", notes: "备注", privacy: "隐私设置", place: "地点" },
  /** The parts of a trip that are read one by one. */
  tripPart: {
    stages: "阶段", legs: "交通路段", commitments: "固定安排", "plan items": "计划项目", outcomes: "结果", goals: "目标", "decision tasks": "待决定事项", proposals: "提议",
    "proposal votes": "提议投票", risks: "风险",
  },
  /** For whom an event is. */
  eventAudience: { circle: "圈子成员", trip: "旅行成员" },
  checkpointStatus: { open: "等待会合", met: "已会合", cancelled: "已取消" },
  flightTime: {
    arrivalLocal: "到达时间", departureLocal: "出发时间", boardingLocal: "登机时间", newDepartureLocal: "新的出发时间", newBoardingLocal: "新的登机时间",
    estimatedDepartureAt: "预计出发时间", estimatedArrivalAt: "预计到达时间",
  },
  /** What the owner set for a Memory, with the quotation marks the sentence has. */
  memorySettings: {
    "“Don't resurface”": "“不再重现”", "“Don't include in recaps”": "“不纳入回顾”", "“Keep private forever”": "“永久保持私密”",
    "“Don't use for personalization”": "“不用于个性化推荐”",
  },
  zones: { "{zone} time": "{zone} 时区", "the time of a place whose time zone we do not know": "时区未知的地点的时间" },
};
