/**
 * When: the days and hours that a question to Compass names, on the clock of the place.
 *
 * "Tonight", "tomorrow morning", "this weekend", "next week" and the weekdays are the same hours as on the search page.
 * Beside them: dates and months, several at once ("today and tomorrow"), from one to another ("Friday to Sunday") and up
 * to or from one ("until Sunday"). A time that was seen and not understood is told (`unclear`): the answer then does not
 * claim to be of that time.
 */

/** From here until just before there. */
export interface TimeSpan { from: number; to: number }
export interface SaidTime {
  /** Any of these. Null: no time was named. */
  when: readonly TimeSpan[] | null;
  /** The question without its time. */
  rest: string;
  unclear: boolean;
}
/** `again`: how long before it there was another one. "Friday to Sunday", said on a Saturday, has begun. `hours`: a part of a day. */
interface Said extends TimeSpan { again?: number; hours?: boolean }

const DAY = 86_400_000, HOUR = 3_600_000, WEEK = 7 * DAY, YEAR = 365 * DAY;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?(?! del\\b)|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const WEEKDAY = "(mon(?:day)?|tue(?:s(?:day)?)?|wed(?:s|nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)";
const PARTS: Record<string, readonly [number, number]> = {
  morning: [6, 12], afternoon: [12, 17], evening: [18, 24], night: [20, 24], "after lunch": [13, 16], "after dinner": [20, 24], "for brunch": [10, 14], brunch: [10, 14],
  "for lunch": [12, 15], "for dinner": [18, 22],
};
const PART = `(?: (?:in the |at )?(${Object.keys(PARTS).join("|")})\\b)?`;
const NUMBERS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, couple: 2, few: 3 };
const NUMBER = "(\\d{1,2}|one|two|three|four|five|six|seven|(?:a )?couple(?: of)?|(?:a )?few)";
const numberOf = (said: string) => Number(said) || (NUMBERS[said.replace(/^a | of$/g, "")] ?? 1);
const LEAD = "(?:\\b(?:in|on|the|during|of) )*", FROM = "(?:\\b(?:in|on|the|during|from) )*", ORDINAL = "(?:st|nd|rd|th)?", NTH = "(\\d{1,2})(?:st|nd|rd|th)\\b(?! (?:floor|street|avenue|district|ward|time|best|wave)\\b)";
const IN_YEAR = "(?:,? (20\\d\\d)\\b)?", TO = "(?: ?[-–—] ?| (?:to|until|till|through|thru) )(?:the )?";

const MOST_TIMES = 4;
const STILL_A_TIME = /\b(?:today|tonight|tomorrow|yesterday|days|weeks?|weekends?|months?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\b/;
const CLOCK = /\b(?:(?:at|by|before|after|from|until|till|around) )?(?:\d{1,2}(?:[:.]\d{2})? ?(?:am|pm)|\d{1,2}:\d{2})\b/g;
const ON_ARRIVAL = /\b(?:when|once|after) (?:we|i) (?:arrive|get there|land|get in)\b|\bon arrival\b/;
/** "In the sun", "Sun City", "Sun Moon Lake". */
const NO_SUNDAY = /(?<=\b(?:some|the|more|in|enough) )sun\b|\bsun(?= (?:city|moon|valley|set|rise)\b)/g;
/** Stand in the text for a time that was read, so that what is between two of them can be seen. */
const HELD = "\uE000", SUN = "\uE001", AT = `${HELD}(\\d)`;

/** `text` is folded: no capitals, no accents. */
export function readTime(text: string, tzOffsetMinutes: number | null, now: number): SaidTime {
  const offset = tzOffsetMinutes ?? 0, here = new Date(now + offset * 60_000);
  const year = here.getUTCFullYear(), month = here.getUTCMonth(), weekday = here.getUTCDay();
  const midnight = (y: number, m: number, d: number) => Date.UTC(y, m, d) - offset * 60_000;
  const today = midnight(year, month, here.getUTCDate()), monday = today + (weekday === 0 ? 1 : 8 - weekday) * DAY, always = now + YEAR;
  const monthOf = (name: string) => MONTHS.indexOf(name.slice(0, 3));
  const wholeMonth = (m: number, y = m < month ? year + 1 : year): Said => ({ from: midnight(y, m, 1), to: midnight(y, m + 1, 1), again: YEAR });
  /** Null: there is no such day. */
  const exactly = (y: number, m: number, day: number): Said | null =>
    day >= 1 && new Date(Date.UTC(y, m, day)).getUTCDate() === day ? { from: midnight(y, m, day), to: midnight(y, m, day) + DAY, again: YEAR } : null;
  /** The next one, if this year's is over. */
  const date = (day: string, m: number, y?: string): Said | null => {
    const one = exactly(y ? Number(y) : year, m, Number(day));
    return !y && (!one || one.from < today) ? exactly(year + 1, m, Number(day)) ?? one : one;
  };
  /** "The 9th": of this month, or of the next one that has it. */
  const nth = (day: string): Said | null => [0, 1, 2].map((more) => exactly(year, month + more, Number(day))).find((one) => one && one.from >= today) ?? null;
  /** From one day of a month to a later one. `last` decides which month, for the first can be over. */
  const upTo = (first: string, lastDay: string, last: Said | null): Said | null =>
    last && Number(first) < Number(lastDay) ? { from: last.from - (Number(lastDay) - Number(first)) * DAY, to: last.to, again: YEAR } : null;
  const day = (ahead: number, part?: string, again?: number): Said => {
    const hours = part ? PARTS[part] : undefined, from = today + ahead * DAY;
    return hours ? { from: from + hours[0] * HOUR, to: from + hours[1] * HOUR, hours: true, again } : { from, to: from + DAY, again };
  };
  const hours = (from: number, to: number): Said => ({ from: today + from * HOUR, to: today + to * HOUR, hours: true });

  const known: [RegExp, (said: RegExpExecArray) => Said | null][] = ([
    [`${FROM}\\b(\\d{1,2})${ORDINAL}${TO}(\\d{1,2})${ORDINAL} (?:of )?${MONTH}\\b${IN_YEAR}`, (said) => upTo(said[1]!, said[2]!, date(said[2]!, monthOf(said[3]!), said[4]))],
    [`\\bbetween (?:the )?(\\d{1,2})${ORDINAL} and (?:the )?(\\d{1,2})${ORDINAL} (?:of )?${MONTH}\\b${IN_YEAR}`, (said) => upTo(said[1]!, said[2]!, date(said[2]!, monthOf(said[3]!), said[4]))],
    [`${FROM}\\b${MONTH} (?:the )?(\\d{1,2})${ORDINAL}${TO}(\\d{1,2})${ORDINAL}\\b(?! ?(?:am\\b|pm\\b|:|(?:of )?${MONTH}))${IN_YEAR}`, (said) => upTo(said[2]!, said[3]!, date(said[3]!, monthOf(said[1]!), said[5]))],
    [`${FROM}\\b${NTH}${TO}${NTH}`, (said) => upTo(said[1]!, said[2]!, nth(said[2]!))],
    // "Friday, 8 January" is one day.
    [`${LEAD}\\b(?:${WEEKDAY},? (?:the )?)?(\\d{1,2})${ORDINAL} (?:of )?${MONTH}\\b${IN_YEAR}`, (said) => date(said[2]!, monthOf(said[3]!), said[4])],
    [`${LEAD}\\b(?:${WEEKDAY},? )?${MONTH} (?:the )?(\\d{1,2})${ORDINAL}\\b(?! ?(?:am\\b|pm\\b|:))${IN_YEAR}`, (said) => date(said[3]!, monthOf(said[2]!), said[4])],
    [`\\b(?:(?:on )?${WEEKDAY},? (?:the )?|(?:on )?the )${NTH}`, (said) => nth(said[2]!)],
    [`\\b(?:the )?day after tomorrow\\b${PART}`, (said) => day(2, said[1])],
    [`\\btomorrow\\b${PART}`, (said) => day(1, said[1])],
    [`\\b(?:this evening|later today|this night)\\b`, () => hours(18, 24)],
    [`\\bthis morning\\b`, () => hours(0, 12)],
    [`\\bthis afternoon\\b`, () => hours(12, 18)],
    [`\\btonight\\b`, () => ({ ...hours(18, 24), hours: false })],
    [`\\btoday\\b${PART}`, (said) => (said[1] ? day(0, said[1]) : { from: now, to: today + DAY })],
    [`\\b(?:in |for |over |during )?(?:the )?(?:next|coming) (?:${NUMBER} )?(days|weeks)\\b`, (said) => ({ from: now, to: today + numberOf(said[1] ?? "few") * (said[2] === "days" ? DAY : WEEK) + DAY })],
    [`\\bin ${NUMBER} days\\b`, (said) => day(numberOf(said[1]!))],
    [`\\bin (?:an |${NUMBER} )(?:hours?|hrs?)\\b`, (said) => { const from = now + numberOf(said[1] ?? "one") * HOUR; return { from, to: from + HOUR, hours: true }; }],
    [`\\bthis week\\b`, () => ({ from: now, to: monday })],
    [`\\bnext week\\b`, () => ({ from: monday, to: monday + WEEK })],
    [`\\bnext weekend\\b`, () => ({ from: monday + 5 * DAY, to: monday + WEEK })],
    [`(?:\\b(?:this|the|on|at|over|coming) )*\\bweekend\\b`, () => ({ from: monday - (weekday === 0 ? 1 : 2) * DAY, to: monday })],
    [`\\bthis month\\b`, () => ({ from: now, to: midnight(year, month + 1, 1) })],
    [`\\bnext month\\b`, () => ({ from: midnight(year, month + 1, 1), to: midnight(year, month + 2, 1) })],
    [`\\bthis year\\b`, () => ({ from: now, to: midnight(year + 1, 0, 1) })],
    [`(?:\\b(?:on|this|the|coming) )*(\\bnext )?\\b${WEEKDAY}\\b${PART}`, (said) => {
      const ahead = (DAYS.indexOf(said[2]!.slice(0, 3)) - weekday + 7) % 7;
      return day(said[1] && ahead === 0 ? 7 : ahead, said[3], WEEK);
    }],
    // "march" and "may" are also other words: alone they are a month only after one of these.
    [`(?:\\b(?:in|this|next|during) |(?<=\\b(?:until|till|by|before|after|from|since|to|between|and) ))${MONTH}\\b${IN_YEAR}`, (said) => wholeMonth(monthOf(said[1]!), said[2] ? Number(said[2]) : undefined)],
    [`\\b(january|february|april|june|july|august|september|october|november|december)\\b${IN_YEAR}`, (said) => wholeMonth(monthOf(said[1]!), said[2] ? Number(said[2]) : undefined)],
  ] as [string, (said: RegExpExecArray) => Said | null][]).map(([pattern, span]) => [new RegExp(pattern), span]);

  const times: Said[] = [];
  let rest = text.replace(CLOCK, " ").replace(ON_ARRIVAL, " "), unclear = rest !== text;
  rest = rest.replace(NO_SUNDAY, SUN);
  while (times.length < MOST_TIMES) {
    const found = known.map(([pattern, span]) => [pattern.exec(rest), span] as const).find(([said]) => said);
    if (!found) break;
    const said = found[0]!, span = found[1](said);
    rest = `${rest.slice(0, said.index)} ${span ? `${HELD}${times.length}` : ""} ${rest.slice(said.index + said[0].length)}`.replace(/\s+/g, " ");
    if (span) times.push(span); else unclear = true;
  }

  const spans: Said[] = [];
  // "Not on Sunday", "this weekend but not Sunday": what is refused is taken out of the rest in the end.
  const refused: Said[] = [];
  rest = rest.replace(/\bnot (?:until|till|before)\b/g, "from").replace(/\bnot after\b/g, "until")
    .replace(new RegExp(`\\b(?:not|no|without|except|excluding)(?: (?:on|for|in|at|during))? ${AT}`, "g"), (_, at: string) => { refused.push(times[Number(at)]!); return " "; });
  // "Friday next week", "Saturdays in February": the day that lies in it, and not today as well.
  rest = rest.replace(new RegExp(`${AT}((?: on)?,? )${AT}`, "g"), (all, a: string, _, b: string) => {
    const one = times[Number(a)]!, two = times[Number(b)]!, [day, whole, n] = two.again === WEEK ? [two, one, b] : [one, two, a];
    if (day.again !== WEEK || whole.again === WEEK || whole.to - whole.from <= DAY) return all;
    const first = Math.max(0, Math.ceil((whole.from - day.to + 1) / WEEK)) * WEEK;
    if (day.from + first >= whole.to) return all;
    times[Number(n)] = { ...day, from: day.from + first, to: day.to + first };
    for (let on = first + WEEK; day.from + on < whole.to; on += WEEK) spans.push({ ...day, from: day.from + on, to: day.to + on });
    return `${HELD}${n}`;
  });
  const take = (pattern: string, read: (first: Said, last: Said, word: string) => Said | null) => {
    rest = rest.replace(new RegExp(pattern, "g"), (_, word: string, first: string, last: string | number) => {
      const span = read(times[Number(first)]!, times[Number(typeof last === "string" ? last : first)]!, word);
      if (span) spans.push(span); else unclear = true;
      return " ";
    });
  };
  const until = (first: Said, last: Said): Said | null => {
    if (first.from < last.to) return { from: first.from, to: last.to };
    return first.again && last.to - (first.from - first.again) < YEAR / 2 ? { from: now, to: last.to } : null;
  };
  take(`\\b(between) (?:the )?${AT} and (?:the )?${AT}`, until);
  take(`(\\bfrom )?${AT} ?(?:to|until|till|through|thru|[-–—]) ?(?:the )?${AT}`, until);
  take(`\\b(until|till|by|before|after|from|since|starting)(?: from| on)?(?: the)? ${AT}`, (time, _, word) => {
    const span = word === "after" ? { from: time.to, to: time.to + YEAR } : /^(?:from|since|starting)$/.test(word) ? { from: time.from, to: always + YEAR } : { from: now, to: word === "before" ? time.from : time.to };
    return span.from < span.to ? span : null;
  });
  take(`()${AT}`, (time) => time);

  for (const no of refused) {
    const left = (spans.length > 0 ? spans : [{ from: now, to: always + YEAR }]).flatMap((one) => [{ ...one, to: Math.min(one.to, no.from) }, { ...one, from: Math.max(one.from, no.to) }]);
    spans.splice(0, spans.length, ...left.filter((one) => one.from < one.to));
  }

  // "Friday and Saturday night": to which of them the night belongs is not clear.
  const ofHours = spans.filter((one) => one.hours).length;
  if (STILL_A_TIME.test(rest) || (ofHours > 0 && ofHours < spans.length)) unclear = true;
  // A meal is also what is asked for, beside the hour that it says. "After dinner" is only an hour.
  const meal = /(?<!\b(?:after|before) )\b(?:breakfast|brunch|lunch|dinner)\b/.exec(text)?.[0];
  if (meal && !rest.includes(meal)) rest = `${meal} ${rest}`;
  rest = rest.replace(/\bafter (?:dinner|work)\b/g, " evening ").replace(/\b(?:after|before) (?:breakfast|brunch|lunch|dinner|work)\b/g, " ").replaceAll(SUN, "sun");
  return { when: spans.length === 0 ? null : spans.map(({ from, to }) => ({ from: Math.max(from, now), to })), rest, unclear };
}
