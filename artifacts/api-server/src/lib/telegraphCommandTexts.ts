/**
 * "Ask Telegraph" in the reader's language: which command a question in it means, and its answer.
 *
 * The answer is built and kept in English (routes/telegraphCommands.ts) and translated when it is sent, so its own
 * sentences are found by their English text (i18n/stored.ts). Names of real venues, ids and codes stay as they are.
 */
import { clockText, withUnit } from "../i18n/format.js";
import { SOURCE_LOCALE, tr, type ServerLocale } from "../i18n/index.js";
import { storedText } from "../i18n/stored.js";
import { placeWord } from "./placeWords.js"; import { simplified } from "../compass/answerWordsEastAsia.js"; import { KOREAN_AND_CHINESE } from "./telegraphCommandWordsEastAsia.js"; import { intentInMoreLanguages } from "./telegraphCommandWordsMore.js";
import type { TelegraphIntent } from "../routes/telegraphCommands.js";

const says = (words: string) => new RegExp(`(?<![\\p{L}\\p{M}])(?:${words})(?![\\p{L}\\p{M}])`, "u");
/** Arabic writes "and", "the" and "for" onto the word, Korean its endings, and Chinese has no spaces, so a part of it is enough. */
const contains = (words: string) => new RegExp(words, "u");

/** The questions the app offers, and close ways to ask them. The first that fits wins. */
const QUESTIONS: [TelegraphIntent, RegExp, RegExp?][] = [
  ["find_food", says("ăn sáng|ăn trưa|ăn tối|ăn uống|đồ ăn|món ăn|chỗ ăn|quán ăn|nhà hàng|ẩm thực|ăn gì|gì ăn|đi ăn|quán (?:phở|bún|cơm|mì|ốc|chay)|đói|cho an|di an|an gi|gi an")],
  ["find_food", contains("طعام|أكل|آكل|نأكل|مطعم|مطاعم|فطور|غداء|عشاء|جائع")],
  ["plan_day", says("kế hoạch|lên lịch|lịch trình"), says("hôm nay|tối nay|đêm nay|ngày mai|cả ngày|trong ngày")],
  ["plan_day", contains("خطة|خطط|خطّط|تخطيط"), contains("اليوم|الليلة|لليلة|ليوم|المساء|غد")],
  ["fix_schedule_conflict", says("trùng|trùng giờ|xung đột|chồng chéo|sửa lịch")],
  ["fix_schedule_conflict", contains("تعارض|تداخل")],
  ["fill_free_time", says("thời gian trống|thời gian rảnh|giờ trống|giờ rảnh|khoảng trống|lấp|rảnh")],
  ["fill_free_time", contains("فراغ")],
  ["find_nightlife", says("về đêm|hộp đêm|chơi đêm|đi chơi tối|quán bar|đi nhậu|đi bar")],
  ["find_nightlife", contains("ليلية|سهرة|سهر|ملهى|نادي|(?<!\\p{L})بار(?!\\p{L})")],
  ["create_meetup_draft", says("gặp mặt|gặp gỡ|hẹn gặp|buổi gặp|tụ tập")],
  ["create_meetup_draft", contains("لقاء|نلتقي|تجمع")],
  ["what_is_missing", says("thiếu|còn thiếu|còn gì|quên gì")],
  ["what_is_missing", contains("ينقص|ناقص|نسيت|المفقود")],
  ["plan_day", says("làm gì|đi đâu|chơi gì|ke hoach"), says("hôm nay|tối nay|đêm nay|ngày mai|hom nay|toi nay|ngay mai")],
  ["plan_day", contains("ماذا [نأ]فعل|أين نذهب|رتب"), contains("اليوم|الليلة|يومي|غد")],
  ["create_meetup_draft", says("hẹn mọi người|rủ mọi người|hẹn cả nhóm")],
  ["add_to_plan", says("thêm"), says("kế hoạch|lịch trình")],
  ["add_to_plan", contains("أضف|إضافة"), contains("خطة|الخطة|خطتي|خطتنا")], ...KOREAN_AND_CHINESE.map(([intent, first, second]): [TelegraphIntent, RegExp, RegExp?] => second === undefined ? [intent, contains(first)] : [intent, contains(first), contains(second)]),
];

/** For a question the English words did not explain. */
export function intentInOtherLanguages(text: string): TelegraphIntent {
  const question = simplified(text.normalize("NFC")).toLocaleLowerCase("vi").replace(/[\u064B-\u0652]/g, "");
  return intentInMoreLanguages(text) ?? QUESTIONS.find(([, first, second]) => first.test(question) && (!second || second.test(question)))?.[0] ?? intentInMoreLanguages(text, true) ?? "unknown";
}

const text = (locale: ServerLocale, english: string): string => storedText(locale, "command", english, (name, value) =>
  name === "meal" || name === "venue" || name === "action" ? text(locale, value)
    : name === "hours" ? withUnit(locale, value, "hour") : name === "min" ? withUnit(locale, value, "minute")
      : name === "clock" ? clockText(locale, value) : value);

export const commandText = (locale: ServerLocale, english: string): string => (locale === SOURCE_LOCALE ? english : text(locale, english));

/** The names routes/telegraphCommands.ts gives to something new. Any other title is a place's own or what the person typed. */
const OUR_TITLES: ReadonlySet<string> = new Set((["nameMorning", "nameDayPlan", "nameTonight", "nameTrip"] as const).map((key) => tr(SOURCE_LOCALE, `command.${key}`)));

/** Only the name something new starts with is for people; the other values are ids and codes. */
export function commandParams<T extends Record<string, string>>(locale: ServerLocale, params: T): T {
  return locale === SOURCE_LOCALE || !OUR_TITLES.has(params.title ?? "") ? params : { ...params, title: text(locale, params.title!) };
}

/** What a button says. "Save Photo spot" is told apart from "Lunch spot" by the name it was made of. */
const actionLabel = (locale: ServerLocale, { label, params }: { label: string; params: Record<string, string> }): string =>
  (params.title && label === tr(SOURCE_LOCALE, "command.savePlaceNamed", { place: params.title }) ? tr(locale, "command.savePlaceNamed", { place: params.title }) : text(locale, label));

interface Command {
  summary: string;
  suggestions: { title: string; reason: string; category: string; estimatedTime: string; priceLevel: string }[];
  proposedActions: { label: string; params: Record<string, string> }[];
}

export function commandForReader<T extends Command>(locale: ServerLocale, command: T): T {
  if (locale === SOURCE_LOCALE) return command;
  return {
    ...command,
    summary: text(locale, command.summary),
    suggestions: command.suggestions.map((idea) => {
      // "350m away · vietnamese · — easy to reach before your meetup" describes a real venue, whose name is its own.
      const isVenue = / away(?: · |$)/.test(idea.reason);
      return {
        ...idea, title: isVenue ? idea.title : text(locale, idea.title), estimatedTime: text(locale, idea.estimatedTime),
        reason: isVenue ? idea.reason.split(" · ").map((part) => { const own = text(locale, part); return own === part ? placeWord(locale, part) : own; }).join(" · ") : text(locale, idea.reason),
      };
    }),
    proposedActions: command.proposedActions.map((action) => ({ ...action, label: actionLabel(locale, action), params: commandParams(locale, action.params) })),
  };
}
