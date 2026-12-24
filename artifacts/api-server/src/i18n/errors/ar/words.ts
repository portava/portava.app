import type { Words } from "../translate.js";

/**
 * Words of ours that stand in a refusal as a value: the state of an event, a category, a field. The list has the name
 * of the value in the sentences, and each word as the server writes it. Machine-made, like the sentences.
 * Where the verb depends on the word, the word is the whole sentence.
 */
export const words: Words = {
  inviteStatus: { accepted: "سبق قبول الدعوة", declined: "سبق رفض الدعوة", cancelled: "سبق إلغاء الدعوة", expired: "انتهت صلاحية الدعوة بالفعل" },
  requestStatus: { accepted: "سبق قبول الطلب", approved: "سبقت الموافقة على الطلب", declined: "سبق رفض الطلب", cancelled: "سبق إلغاء الطلب", expired: "انتهت صلاحية الطلب بالفعل" },
  offerStatus: { accepted: "سبق قبول العرض", declined: "سبق رفض العرض", withdrawn: "سبق سحب العرض", expired: "انتهت صلاحية العرض بالفعل" },
  layoverStatus: { completed: "اكتمل هذا الترانزيت بالفعل", cancelled: "أُلغي هذا الترانزيت بالفعل", expired: "انتهى هذا الترانزيت بالفعل" },
  tripRole: { owner: "صاحب الرحلة", co_host: "مضيف مشارك", member: "عضو", viewer: "مُشاهد" },
  tripStatus: {
    draft: "مسودة", planning: "قيد التخطيط", upcoming: "قادمة", active: "جارية", completed: "مكتملة", cancelled: "ملغاة", archived: "مؤرشفة", finished: "منتهية", "something else": "حالة أخرى",
  },
  planStatus: {
    draft: "مسودة", proposed: "مقترح", tentative: "مبدئي", confirmed: "مؤكد", in_progress: "قيد التنفيذ", done: "منجز", moved: "منقول", cancelled: "ملغى", skipped: "تم تخطيه",
    finished: "منتهٍ", "something else": "حالة أخرى",
  },
  routeStatus: { draft: "مسودة", active: "قيد الاستخدام", completed: "مكتملة", cancelled: "ملغاة" },
  eventState: { draft: "مسودة", open: "مفتوحة", full: "مكتملة العدد", waitlist: "بقائمة انتظار", started: "جارية", completed: "منتهية", cancelled: "ملغاة", archived: "مؤرشفة" },
  bookingStatus: {
    pending: "قيد الانتظار", requested: "مطلوب", confirmed: "مؤكد", scheduled: "مجدول", in_progress: "قيد التنفيذ", completed: "مكتمل", completed_pending_traveler_confirmation: "بانتظار تأكيد المسافر",
    cancelled: "ملغى", cancelled_by_traveler: "ألغاه المسافر", cancelled_by_buddy: "ألغاه الرفيق", declined: "مرفوض", expired: "منتهي الصلاحية", disputed: "محل نزاع", no_show_pending: "مراجعة عدم الحضور",
  },
  buddyStatus: { draft: "مسودة", pending: "قيد المراجعة", active: "نشط", paused: "متوقف مؤقتًا", rejected: "مرفوض", suspended: "معلّق" },
  storyState: { active: "معروضة", expired: "منتهية", saved: "محفوظة", deleted: "محذوفة", removed: "مُزالة" },
  memoryState: {
    candidate: "مسودة", confirmed: "مؤكدة", active: "منشورة", archived: "مؤرشفة", rejected: "مرفوضة", merged: "مدمجة", deleted: "محذوفة", finished: "منتهية",
  },
  postStatus: { published: "تم نشره", canceled: "تم إلغاؤه", expired: "انتهت صلاحيته" },
  mediaKind: { image: "صورة", video: "فيديو" },
  feed: { for_you: "«لك»", following: "من تتابعهم" },
  buddyCategory: {
    arrival: "الوصول", city: "المدينة", nightlife: "الحياة الليلية", language: "اللغة", content: "المحتوى", food: "الطعام", nature: "الطبيعة", culture: "الثقافة", adventure: "المغامرة",
    shopping: "التسوّق", wellness: "العافية", other: "أخرى", layover: "الترانزيت", group: "المجموعات",
  },
  supportCategory: {
    cash_dispute: "نزاع على مبلغ نقدي", refund_request: "طلب استرداد", buddy_no_show: "عدم حضور الرفيق", traveler_no_show: "عدم حضور المسافر", venue_scam: "احتيال في المكان",
    off_app_payment: "دفع خارج التطبيق", route_changed: "تغيير المسار", fake_profile: "ملف شخصي مزيّف", other: "أخرى",
  },
  changeField: { date: "التاريخ", start_time: "وقت البدء", duration_h: "المدة", service: "الخدمة", price_usd: "السعر" },
  /** What only the person who added a private plan can change. */
  planField: { title: "العنوان", notes: "الملاحظات", privacy: "الخصوصية", place: "المكان" },
  /** The parts of a trip that are read one by one. */
  tripPart: {
    stages: "مراحل", legs: "مقاطع التنقّل في", commitments: "التزامات", "plan items": "عناصر خطة", outcomes: "نتائج", goals: "أهداف", "decision tasks": "مهام القرار في", proposals: "مقترحات",
    "proposal votes": "الأصوات على مقترحات", risks: "مخاطر",
  },
  /** For whom an event is. */
  eventAudience: { circle: "الدائرة", trip: "الرحلة" },
  checkpointStatus: { open: "مفتوحة", met: "تم اللقاء", cancelled: "ملغاة" },
  flightTime: {
    arrivalLocal: "وقت الوصول", departureLocal: "وقت المغادرة", boardingLocal: "وقت الصعود إلى الطائرة", newDepartureLocal: "وقت المغادرة الجديد", newBoardingLocal: "وقت الصعود الجديد إلى الطائرة",
    estimatedDepartureAt: "وقت المغادرة المتوقع", estimatedArrivalAt: "وقت الوصول المتوقع",
  },
  /** What the owner set for a Memory, with the quotation marks the sentence has. */
  memorySettings: {
    "“Don't resurface”": "«عدم إعادة إظهارها»", "“Don't include in recaps”": "«عدم تضمينها في الملخصات»", "“Keep private forever”": "«إبقاؤها خاصة إلى الأبد»",
    "“Don't use for personalization”": "«عدم استخدامها للتخصيص»",
  },
  zones: { "{zone} time": "توقيت {zone}", "the time of a place whose time zone we do not know": "توقيت مكان لا نعرف منطقته الزمنية" },
};
