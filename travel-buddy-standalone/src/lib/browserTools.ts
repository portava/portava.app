import { classifyBrowserLink, isBrowserDownloadUrl } from './browserLinkPolicy.ts';

export const retention = 30 * 86400000;
export type Visit = { url: string; at: number };
export type TravelTopic = 'food' | 'stays' | 'events' | 'transport';
const topics: Record<TravelTopic, RegExp> = {
  food: /\b(food|restaurants?|dining|cafe|menu|coffee|brunch)\b/i,
  stays: /\b(hotels?|stays?|resort|accommodation|hostel)\b/i,
  events: /\b(events?|tickets?|concert|festival|music)\b/i,
  transport: /\b(flights?|train|ferry|transit|transport|airline)\b/i,
};
export function travelTopic(label: string) {
  return (Object.keys(topics) as TravelTopic[]).find(topic => topics[topic].test(label));
}
export type Preferences = {
  history: boolean; ads: boolean; visits: Visit[]; trusted: string[];
  currency: string; interests: Partial<Record<TravelTopic, number>>;
};
export function defaults(): Preferences {
  return { history: false, ads: false, visits: [], trusted: [], currency: 'USD', interests: {} };
}
export function securePage(raw: string) {
  const page = classifyBrowserLink(raw);
  return page.kind === 'web' && page.secure && !isBrowserDownloadUrl(page.url) ? new URL(page.url) : null;
}

// Only short public slugs. Never retain search parameters, fragments, confirmation
// pages, identifiers or credentials. A rejected path can still be shared manually.
export function publicLink(raw: string): string | null {
  const url = securePage(raw);
  if (!url || !url.hostname.includes('.') || url.port || /^[\d.]+$/.test(url.hostname)) return null;
  const clean = url.origin + url.pathname;
  if (clean.length > 220 || !/^\/[a-zA-Z0-9/-]*$/.test(url.pathname) ||
    /(?:login|log-in|auth|reset|token|invite|user|account|profile|password|pay|billing|cart|checkout|bookings?|confirm|reservations?|order|receipt|private|medical|health|bank|verify|session|oauth|sign[-]?in|callback|secure|wallet|inbox|message|ticket[-/]?\d|[a-z0-9]{22}|\d{5})/i.test(clean)) return null;
  return clean;
}
export function possibleBooking(title: string, raw: string) {
  const path = securePage(raw)?.pathname ?? '';
  return !/cancel|failed|pending|not confirmed|declined/i.test(title + path) &&
    /(?:booking|reservation|order|flight|ticket)[ -](?:confirmed|confirmation|successful)|(?:confirmed)[ -](?:booking|reservation)|đặt (?:phòng|chỗ) thành công|予約完了|預訂確認|预订成功/i.test(title + ' ' + path);
}
export function normalizePreferences(data: Partial<Preferences>, now = Date.now()): Preferences {
  const result = defaults();
  result.history = data.history === true;
  result.ads = data.ads === true;
  if (typeof data.currency === 'string' && /^[A-Z]{3}$/.test(data.currency)) result.currency = data.currency;
  if (Array.isArray(data.trusted)) result.trusted = data.trusted.filter(origin =>
    typeof origin === 'string' && origin.length <= 120 && securePage(origin)?.origin === origin).slice(0, 8);
  if (result.history && Array.isArray(data.visits)) result.visits = data.visits.filter(v =>
    v && typeof v.url === 'string' && publicLink(v.url) === v.url && Number.isFinite(v.at)
    && v.at <= now && v.at > now - retention).map(({ url, at }) => ({ url, at })).slice(0, 30);
  if (result.ads) for (const key of Object.keys(topics) as TravelTopic[]) {
    const time = data.interests?.[key];
    if (typeof time === 'number' && time <= now && time > now - retention) result.interests[key] = time;
  }
  return result;
}
export function recordVisit(prefs: Preferences, raw: string, title: string, now = Date.now()) {
  const p = normalizePreferences(prefs, now);
  const url = publicLink(raw);
  if (!url) return p;
  if (p.history) p.visits = [{ url, at: now }, ...p.visits.filter(v => v.url !== url)].slice(0, 30);
  const interest = p.ads && travelTopic(title);
  if (interest) p.interests[interest] = now;
  return p;
}

// Reorder only already-labelled paid slots. Preserve organic order and disclosures.
export function rankSponsored<T extends { promotionLabel?: string; label: string; feedback?: { category: string | null } }>(
  items: T[], prefs: Preferences, now = Date.now(),
): T[] {
  if (!prefs.ads) return items;
  const paid = (item: T) => item.promotionLabel === 'Sponsored';
  const score = (item: T) => {
    const topic = travelTopic(item.feedback?.category || item.label);
    const at = topic ? prefs.interests[topic] : undefined;
    return at && at <= now && at > now - retention ? at : 0;
  };
  const sorted = items.filter(paid).sort((a, b) => score(b) - score(a));
  let index = 0;
  return items.map(item => paid(item) ? sorted[index++] : item);
}

export function validDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function quoteAmount(data: unknown, amount: string, from: string, to: string, now = Date.now()) {
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(amount) || !data || typeof data !== 'object') return null;
  const r = data as Record<string, unknown>;
  if (r.base !== from || r.quote !== to || typeof r.date !== 'string' || !validDay(r.date)
    || typeof r.rate !== 'number' || !Number.isFinite(r.rate) || r.rate <= 0) return null;
  const age = now - Date.parse(r.date);
  const total = Number(amount) * r.rate;
  if (!Number.isFinite(total) || age < -86400000 || age > 7 * 86400000) return null;
  return { total, date: r.date };
}

export async function convertPrice(amount: string, from: string, to: string) {
  if (![from, to].every(code => /^[A-Z]{3}$/.test(code))) throw new Error('Currency code');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch('https://api.frankfurter.dev/v2/rate/' + from + '/' + to,
      { signal: controller.signal, credentials: 'omit' });
    if (!res.ok) throw new Error('Rate unavailable');
    const result = quoteAmount(await res.json(), amount, from, to);
    if (!result) throw new Error('Check the rate');
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: to }).format(result.total)
      + ' · ' + to + ' estimate · ' + result.date;
  } finally { clearTimeout(timer); }
}

export function visiblePrices(text: string) {
  // Deliberately omit ambiguous $ and ¥ symbols. Require an explicit currency.
  const values = new Map<string, { amount: string; currency: string }>();
  const code = '(USD|VND|THB|EUR|GBP|PHP|JPY|CNY|KRW|CAD|AUD|SGD|HKD|IDR|INR|₫|฿|€|£|₱|₩|₹)';
  const number = '(\\d[\\d,.]*\\d|\\d)';
  const symbols: Record<string, string> = { '₫':'VND', '฿':'THB', '€':'EUR', '£':'GBP', '₱':'PHP', '₩':'KRW', '₹':'INR' };
  for (const found of text.slice(0,1200).matchAll(new RegExp(code + '\\s*' + number + '|' + number + '\\s*' + code, 'gi'))) {
    const unit = (found[1] || found[4]).toUpperCase();
    const currency = symbols[unit] || unit;
    const raw = found[2] || found[3];
    const grouped = /^\d{1,3}([.,])\d{3}(?:\1\d{3})*$/.test(raw);
    const amount = grouped ? raw.replace(/[,.]/g, '') : raw.replace(',', '.');
    if (/^\d{1,12}(\.\d{1,2})?$/.test(amount)) values.set(currency + amount, { amount, currency });
    if (values.size === 8) break;
  }
  return [...values.values()];
}
