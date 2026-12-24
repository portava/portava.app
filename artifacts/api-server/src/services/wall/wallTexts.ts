/**
 * The Wall in the reader's language, as its answers leave (routes/wall.ts, routes/wallMoments.ts).
 *
 * Until then everything speaks English: a discovery reason is compared, entries are ranked, deduplicated and logged,
 * and the stored session intent is read again by the next request. Only what the server says is read here. A button is
 * found by its type, a line by the message it was made from. Titles, names, places and what people wrote stay as they
 * are, also inside our sentences.
 */
import { formatList, withUnit } from "../../i18n/format.js";
import { SOURCE_LOCALE, tr, type ServerLocale } from "../../i18n/index.js";
import { trName } from "../../i18n/names.js";
import { storedText } from "../../i18n/stored.js";
import { placeWord } from "../../lib/placeWords.js";
import type { ContextThread, LiveForYouItem, PublicActorRef, PublicPlaceRef, StructuredIntent, WallAction, WallProjection } from "../../lib/wallProjection.js";
import type { WallMoment } from "../../lib/wallMoments.js";

const words = (locale: ServerLocale, english: string): string => storedText(locale, "wall", english, (name, value) => {
  switch (name) {
    case "min": return withUnit(locale, value, "minute");
    case "level": return crowdLevel(locale, value);
    case "signals": return formatList(locale, value.split(/, | and /).map((signal) => words(locale, signal)));
    case "topic": return placeWord(locale, value);
    case "place": return placeName(locale, value);
    case "title": return value === "an event" ? tr(locale, "wall.anEvent") : value;
    default: return value;
  }
});

/** "busy", as a live reading stores it. */
const crowdLevel = (locale: ServerLocale, level: string): string => trName(locale, "liveReading", level, level);

/** What the loaders call a place or a person without a name. A person who has a handle chose that name. */
const placeName = (locale: ServerLocale, name: string): string => (name === tr(SOURCE_LOCALE, "untitled.place") ? tr(locale, "untitled.place") : name);
const actorForReader = (locale: ServerLocale, actor: PublicActorRef): PublicActorRef => ({
  ...actor,
  ...(!actor.handle && actor.displayName === tr(SOURCE_LOCALE, "untitled.traveler") ? { displayName: tr(locale, "untitled.traveler") } : {}),
  ...(actor.buddyRole ? { buddyRole: buddyRole(locale, actor.buddyRole) } : {}),
});
const placeForReader = (locale: ServerLocale, place: PublicPlaceRef): PublicPlaceRef => ({ ...place, name: placeName(locale, place.name) });

/** "Nightlife Buddy" is made from the kind of the booking (WallCandidateLoaders.buddyRoleLabel). */
function buddyRole(locale: ServerLocale, role: string): string {
  const kind = /^(.+) Buddy$/.exec(role)?.[1]?.toLowerCase();
  return kind ? tr(locale, "wall.buddyRole", { category: trName(locale, "bookings", `category_${kind}`, kind) }) : words(locale, role);
}

function actionForReader(locale: ServerLocale, action: WallAction): WallAction {
  const key = action.type === "save" && action.params?.saved ? "saved" : action.type === "open_object" && action.targetType === "memory" ? "revisit" : action.type;
  return { ...action, label: trName(locale, "wall", `act_${key}`, action.label) };
}

/** Paid content has to stay recognisable as such in every language. */
const promotionLabel = (locale: ServerLocale, label: string): string => storedText(locale, "liveReading", label);

const threadForReader = (locale: ServerLocale, thread: ContextThread): ContextThread => ({
  ...thread,
  label: words(locale, thread.label),
  ...(thread.reason ? { reason: words(locale, thread.reason) } : {}),
  ...(thread.promotionLabel ? { promotionLabel: promotionLabel(locale, thread.promotionLabel) } : {}),
  ...(thread.action ? { action: actionForReader(locale, thread.action) } : {}),
});

/** A Buddy's own line, and under it "Around Hội An · Old Town", which is ours up to the city. */
function opportunityText(locale: ServerLocale, text: string, area: unknown): string {
  if (typeof area !== "string" || !area) return text;
  const lines = text.split("\n");
  const last = lines.pop()!;
  const ours = tr(SOURCE_LOCALE, "wall.around", { city: area });
  if (last !== ours && !last.startsWith(`${ours} · `)) return text;
  return [...lines, tr(locale, "wall.around", { city: area }) + last.slice(ours.length)].join("\n");
}

export function wallItemsForReader(locale: ServerLocale, items: WallProjection[]): WallProjection[] {
  if (locale === SOURCE_LOCALE) return items;
  return items.map((item) => ({
    ...item,
    ...(item.actor ? { actor: actorForReader(locale, item.actor) } : {}),
    ...("participants" in item && item.participants ? { participants: item.participants.map((one) => actorForReader(locale, one)) } : {}),
    ...(item.place ? { place: placeForReader(locale, item.place) } : {}),
    ...(item.actions ? { actions: item.actions.map((action) => actionForReader(locale, action)) } : {}),
    ...(item.contextThread ? { contextThread: threadForReader(locale, item.contextThread) } : {}),
    ...(item.objectType === "discovery" ? { discoveryReason: words(locale, item.discoveryReason) } : {}),
    ...(item.objectType === "contextual_opportunity" && item.text
      ? { text: opportunityText(locale, item.text, item.actions?.find((action) => action.type === "book_buddy")?.params?.area) } : {}),
  }) as WallProjection);
}

/** "An Thượng · busy" starts with the name of the subject, which may hold a "·" of its own; the rest is ours. */
function stripLabel(locale: ServerLocale, { label, subject }: LiveForYouItem): string {
  const name = subject?.name ?? tr(SOURCE_LOCALE, "wall.nearby");
  if (label !== name && !label.startsWith(`${name} · `)) return words(locale, label);
  const place = subject?.name ? placeName(locale, subject.name) : tr(locale, "wall.nearby");
  if (label === name) return place;
  const state = label.slice(name.length + 3);
  const own = words(locale, state);
  return tr(locale, "wall.placeState", { place, state: own === state ? crowdLevel(locale, state) : own });
}

export function liveStripForReader(locale: ServerLocale, items: LiveForYouItem[]): LiveForYouItem[] {
  if (locale === SOURCE_LOCALE) return items;
  return items.map((item) => ({
    ...item,
    label: stripLabel(locale, item),
    ...(item.subject ? { subject: placeForReader(locale, item.subject) } : {}),
    ...(item.promotionLabel ? { promotionLabel: promotionLabel(locale, item.promotionLabel) } : {}),
    ...(item.action ? { action: actionForReader(locale, item.action) } : {}),
  }));
}

/** The modes and interests of the filters are ours; a city, a place, a person and a keyword are names. */
export function intentForReader<T extends StructuredIntent | null | undefined>(locale: ServerLocale, intent: T): T {
  if (locale === SOURCE_LOCALE || !intent) return intent;
  return {
    ...intent,
    filters: intent.filters.map((filter) => (filter.kind === "mode" ? { ...filter, label: trName(locale, "wall", `mode_${filter.value}`, filter.label) }
      : filter.kind === "interest" ? { ...filter, label: placeWord(locale, filter.label) } : filter)),
  };
}

export const quickMediaForReader = <T extends { actor: PublicActorRef }>(locale: ServerLocale, items: T[]): T[] =>
  locale === SOURCE_LOCALE ? items : items.map((item) => ({ ...item, actor: actorForReader(locale, item.actor) }));

/** What changed at a place, said again from the change itself (lib/wallMoments.ts reasonText). */
export function momentForReader<T extends Pick<WallMoment, "transition" | "reason">>(locale: ServerLocale, moment: T): T {
  if (locale === SOURCE_LOCALE) return moment;
  const { kind, from, to } = moment.transition;
  const value = (raw: string | null): string => {
    if (kind === "queue_change") return raw === null ? "?" : withUnit(locale, raw, "minute");
    if (raw === null) return tr(locale, "wall.unknown");
    return kind === "crowd_shift" ? trName(locale, "placeDecision", `crowd_${raw}`, raw) : trName(locale, "placeDecision", `vibe_${raw}`, raw);
  };
  return { ...moment, reason: { ...moment.reason, text: tr(locale, `wall.${kind}`, { from: value(from), to: value(to) }) } };
}
