import type { heartbeat as en } from "../en/heartbeat.js";
import type { Translation } from "../../index.js";

export const heartbeat: Translation<typeof en> = {
  overlaps: "يتداخل \"{first}\" ({start}–{end}) مع \"{second}\" الساعة {time}.",
  shortGap: "ينتهي \"{first}\" الساعة {end} ويبدأ \"{second}\" الساعة {time} — الفاصل {gap} فقط، بينما يستغرق الوصول نحو {min}.",
  weatherClash: "لا يناسب الطقس المتوقع ({weather}، {mm} مم) \"{title}\" يوم {day} — فهو نشاط في الهواء الطلق.",
  meetupCancelled: "\"{title}\" مرتبط بلقاء أُلغي.",
  cancelled: "أُلغي \"{title}\".",
  cancelledNote: "أُلغي \"{title}\" — {note}.",
  delayed: "تأخرت وسيلة النقل إلى \"{title}\" نحو {min}.",
  delayedNote: "تأخرت وسيلة النقل إلى \"{title}\" نحو {min} — {note}.",
  mayBeClosed: "قد يكون \"{title}\" مغلقًا في الوقت المخطط.",
  mayBeClosedNote: "قد يكون \"{title}\" مغلقًا في الوقت المخطط — {note}.",
  startLater: "{issue} الاقتراح: تأخير بداية \"{title}\" {min}.",
  startEarlier: "{issue} الاقتراح: تقديم بداية \"{title}\" {min} لتوفير الوقت.",
  shiftLater: "{issue} الاقتراح: تأخيره {min}.",
  markCancelled: "{issue} الاقتراح: وضع علامة ملغى عليه. يبقى كل شيء آخر كما هو.",
  markCancelledMoveUp: "{issue} الاقتراح: وضع علامة ملغى عليه وتقديم \"{title}\" للاستفادة من الوقت الفارغ. يبقى كل شيء آخر كما هو.",
  indoorInstead: "{issue} يمكن اختيار بديل داخلي أو يوم آخر.",
  markTentative: "{issue} الاقتراح: اعتباره مبدئيًا إلى أن تتأكد ساعات العمل.",
  rainOn: "أمطار يوم {day}",
  rainOnDetail: "{weather}، {mm} مم — قد تحتاج خطط ذلك اليوم إلى بديل داخلي.",
  gone: "{title}: لم يعد هذا العنصر موجودًا",
  fixed: "{title}: هذا العنصر ثابت — لا يُنقل تلقائيًا أبدًا",
  notPermitted: "{title}: إعدادات الطيار الآلي لديك لا تسمح بذلك",
};
