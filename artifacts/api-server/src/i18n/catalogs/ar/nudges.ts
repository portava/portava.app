import type { nudges as en } from "../en/nudges.js";
import type { Translation } from "../../index.js";

export const nudges: Translation<typeof en> = {
  closedReminderTitle: "تذكير بفعالية محفوظة",
  closedReminderBody: "التفاصيل غير متاحة حاليًا.",

  layoverChangedTitle: "تغيّرت خيارات الترانزيت",
  layoverMovedTitle: "تغيّر وقت الترانزيت",
  layoverVerdict: "تغيّر التقييم بشأن الخروج من المطار",
  layoverReturnState: "تغيّر موعد العودة إلى المطار",
  layoverTier: "تغيّر تصنيف الترانزيت",
  layoverOptionsLost: {
    zero: "كل الخيارات المخططة ما زالت مناسبة", one: "خيار مخطط واحد لم يعد مناسبًا", two: "خياران مخططان لم يعودا مناسبين",
    few: "{count} خيارات مخططة لم تعد مناسبة", many: "{count} خيارًا مخططًا لم يعد مناسبًا", other: "{count} خيار مخطط لم يعد مناسبًا",
  },
  layoverOptionsGained: {
    zero: "لا خيارات جديدة", one: "خيار جديد واحد أصبح مناسبًا", two: "خياران جديدان أصبحا مناسبين",
    few: "{count} خيارات جديدة أصبحت مناسبة", many: "{count} خيارًا جديدًا أصبح مناسبًا", other: "{count} خيار جديد أصبح مناسبًا",
  },
  layoverUsableTime: {
    zero: "لم يتغيّر الوقت المتاح", one: "تغيّر الوقت المتاح بمقدار {count} دقيقة", two: "تغيّر الوقت المتاح بمقدار {count} دقيقة",
    few: "تغيّر الوقت المتاح بمقدار {count} دقائق", many: "تغيّر الوقت المتاح بمقدار {count} دقيقة", other: "تغيّر الوقت المتاح بمقدار {count} دقيقة",
  },
  layoverDeadline: {
    zero: "لم يتغيّر آخر موعد للعودة", one: "تغيّر آخر موعد للعودة بمقدار {count} دقيقة", two: "تغيّر آخر موعد للعودة بمقدار {count} دقيقة",
    few: "تغيّر آخر موعد للعودة بمقدار {count} دقائق", many: "تغيّر آخر موعد للعودة بمقدار {count} دقيقة", other: "تغيّر آخر موعد للعودة بمقدار {count} دقيقة",
  },
  layoverReasonCodes: "أسباب جديدة: {codes}",
};
