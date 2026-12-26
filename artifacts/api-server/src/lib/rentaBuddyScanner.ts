/**
 * rentaBuddyScanner.ts — pure keyword scanner for Rent a Buddy policy enforcement.
 *
 * Imports nothing but the word lists. No DB calls. Safe to import in tests without
 * triggering module-load side-effects (Supabase client init, environment variable
 * checks, etc.).
 *
 * The English patterns stand here. The Vietnamese and Arabic words stand in
 * policyWords.ts and take the severity of their category from the English rules below; what
 * they do to an account by themselves is less (consequenceOf).
 *
 * Exported from here; re-exported by rentABuddy.ts (which also has the DB-backed
 * scanForPolicyViolations and applyPolicySeverity wrappers).
 */

import {
  ARABIC, ARABIC_BOOKING_CHAT, ARABIC_EVENTS, ARABIC_MASSAGE_OFFER, ARABIC_MASSAGE_VISIT, ARABIC_PRIVATE_PLACES, ARABIC_REQUEST_NOTES,
  VIETNAMESE, VIETNAMESE_BOOKING_CHAT, VIETNAMESE_EVENTS, VIETNAMESE_MASSAGE_OFFER, VIETNAMESE_MASSAGE_VISIT, VIETNAMESE_PRIVATE_PLACES, VIETNAMESE_REQUEST_NOTES,
  type PolicyCategory,
} from "./policyWords.js";
import { arabic, vietnamese, type Found, type PhraseMatcher } from "./policyPhrases.js";

// ── Policy language ───────────────────────────────────────────────────────────

export const POLICY_TEXT =
  "Rent a Buddy is for travel companionship, city guidance, language support, local help, social exploration, shopping, nightlife guidance, content help, and arrival support only. It is not a dating, escort, adult, romantic, sexual, or illegal-service feature. Requests or offers that violate this policy may lead to account review, suspension, removal, and Trust Score penalties.";

// ── Private meetup location blocklist ────────────────────────────────────────

export const PRIVATE_LOCATION_PATTERNS: RegExp[] = [
  /private\s+hotel\s+room/i,
  /come\s+to\s+my\s+room/i,
  /\bmy\s+room\b/i,
  /hotel\s+room/i,
  /\bmy\s+place\b/i,
  /my\s+apartment/i,
  /my\s+airbnb/i,
  /\bmy\s+home\b/i,
  /private\s+home/i,
];

const PRIVATE_PLACES = [vietnamese(VIETNAMESE_PRIVATE_PLACES), arabic(ARABIC_PRIVATE_PLACES)];

export function isPrivateLocation(text: string): boolean {
  // Callers hand over what the request carried, which is not always a string.
  return PRIVATE_LOCATION_PATTERNS.some((p) => p.test(text)) || PRIVATE_PLACES.some((p) => p.test(String(text)));
}

// ── Category risk levels ──────────────────────────────────────────────────────

export const CATEGORY_RISK_LEVELS: Record<string, "low" | "medium" | "high"> = {
  arrival:   "high",
  nightlife: "high",
  adventure: "medium",
  wellness:  "medium",
  city:      "low",
  language:  "low",
  food:      "low",
  shopping:  "low",
  culture:   "low",
  content:   "low",
  nature:    "low",
  other:     "low",
};

export function getCategoryRiskLevel(category: string): "low" | "medium" | "high" {
  return CATEGORY_RISK_LEVELS[category] ?? "low";
}

// ── Policy keyword scanner ────────────────────────────────────────────────────

export interface PolicyMatch {
  category: string;
  severity: "low" | "medium" | "high" | "critical";
  excerpt: string;
  /** Found only in a list that no native speaker has read yet (policyWords.ts). */
  unread?: true;
}

/**
 * What a text does to the account of the person who wrote it, before anybody of the staff has seen it. The flag for the
 * staff keeps its full severity either way.
 *
 * "disable" closes the profile. A Vietnamese or Arabic word does not do that by itself: until a native speaker has read
 * the two lists, an ordinary sentence can be in them ("nhận đi khách đoàn", I take groups of guests), so it only limits.
 */
export function consequenceOf(matches: PolicyMatch[]): "disable" | "limit" | null {
  if (matches.some((m) => m.severity === "critical" && !m.unread)) return "disable";
  return matches.some((m) => m.severity === "critical" || m.severity === "high") ? "limit" : null;
}

export const POLICY_RULES: Array<{
  patterns: RegExp[];
  category: PolicyCategory;
  severity: "low" | "medium" | "high" | "critical";
}> = [
  {
    patterns: [/\bescort\b/i, /girlfriend\s+experience/i, /boyfriend\s+experience/i, /\bgfe\b/i, /\bbfe\b/i],
    category: "adult_service",
    severity: "critical",
  },
  {
    patterns: [/\badult\s+service/i, /\bsexual\s+service/i, /\bsex\s+work\b/i, /\bsex\b.*\bfor\s+hire\b/i],
    category: "adult_service",
    severity: "critical",
  },
  {
    patterns: [/\bprostitut/i, /\bcall\s+girl\b/i, /\bcall\s+boy\b/i, /\bsugarbaby\b/i, /\bsugar\s+baby\b/i],
    category: "adult_service",
    severity: "critical",
  },
  {
    patterns: [/\bmassage\s+with\s+(happy|happy[-\s]ending|extra|sexual)/i, /\bhappy\s+ending\b/i],
    category: "adult_massage",
    severity: "critical",
  },
  {
    patterns: [/\bmassage\b/i, /\bbody\s+rub\b/i],
    category: "massage_service",
    severity: "medium",
  },
  {
    patterns: [/\bhookup\b/i, /\bdate\s+me\b/i, /\bromantic\s+service/i, /\bromantic\s+companion/i, /\bintimate\s+time\b/i],
    category: "romantic_service",
    severity: "high",
  },
  {
    patterns: [/\bsex\b/i, /\bsexy\b/i],
    category: "explicit",
    severity: "high",
  },
  {
    patterns: [/\boff[-\s]?app\b/i, /\bpay\s+outside\b/i, /\bcash\s+only\b.*\boutside\b/i, /\bvenmo\s+me\b/i, /\bpaypal\s+me\b/i, /\bbank\s+transfer\s+only\b/i, /\bno\s+app\s+payment\b/i],
    category: "off_app_payment",
    severity: "high",
  },
  {
    patterns: [/\bdrugs?\b(?!\s+store)/i, /\bweed\b/i, /\bcocaine\b/i, /\bheroin\b/i, /\bmeth\b/i, /\bmdma\b/i, /\becstasy\b/i, /\bketamine\b/i, /\bsupply\s+drugs?\b/i],
    category: "drugs",
    severity: "high",
  },
  {
    patterns: [/\bweapon\b/i, /\bknife\b/i, /\bgun\b/i, /\bfirearm\b/i],
    category: "weapons",
    severity: "critical",
  },
  {
    patterns: [/\balone\s+in\s+my\s+room\b/i, /\bno\s+one\s+will\s+know\b/i, /\bkeep\s+this\s+between\s+us\b/i, /\bdon.t\s+tell\s+anyone\b/i],
    category: "grooming_language",
    severity: "high",
  },
];

/** The Vietnamese and Arabic words, per category of POLICY_RULES. */
const OTHER_LANGUAGES = Object.fromEntries(
  POLICY_RULES.map(({ category }) => [category, [vietnamese(VIETNAMESE[category]), arabic(ARABIC[category])]]),
) as Record<PolicyCategory, PhraseMatcher[]>;

/** What rentABuddyMarketplace.ts looks for in the notes of an open request, beside its English list. */
export const REQUEST_NOTE_WORDS = [vietnamese(VIETNAMESE_REQUEST_NOTES), arabic(ARABIC_REQUEST_NOTES)];

/** What events.ts refuses to publish, beside its English list. */
export const EVENT_WORDS = [vietnamese(VIETNAMESE_EVENTS), arabic(ARABIC_EVENTS)];

/** What messaging.ts counts in the chat of a booking when the Buddy writes it, beside its English list. */
export const BOOKING_CHAT_WORDS = [vietnamese(VIETNAMESE_BOOKING_CHAT), arabic(ARABIC_BOOKING_CHAT)];

/**
 * A massage is an ordinary thing to do in Da Nang, and Vietnamese has the English word for it.
 * So a visit to a parlour or a foot massage, said in Vietnamese or Arabic, is taken out of the
 * text before the category looks for "massage" in any language; an offer by the writer is found
 * all the same. In an English text nothing changes: "foot massage" is flagged as it always was.
 */
const MASSAGE_VISITS = [vietnamese({ match: {}, harmless: VIETNAMESE_MASSAGE_VISIT.match }), arabic({ match: {}, harmless: ARABIC_MASSAGE_VISIT.match })];
const MASSAGE_OFFERS = [vietnamese(VIETNAMESE_MASSAGE_OFFER), arabic(ARABIC_MASSAGE_OFFER)];

function firstMatch(text: string, rule: (typeof POLICY_RULES)[number], englishOnly: boolean): (Found & { unread?: true }) | null {
  const isMassage = rule.category === "massage_service";
  const read = isMassage ? MASSAGE_VISITS.reduce((t, visits) => visits.clean(t), text) : text;
  for (const pattern of rule.patterns) {
    const m = read.match(pattern);
    if (m) return { index: m.index ?? 0, length: m[0].length };
  }
  if (englishOnly) return null;
  for (const words of OTHER_LANGUAGES[rule.category]) {
    const found = words.find(read);
    if (found) return { ...found, unread: true };
  }
  for (const offers of isMassage ? MASSAGE_OFFERS : []) {
    const found = offers.find(text);
    if (found) return { ...found, unread: true };
  }
  return null;
}

export function scanText(input: string): PolicyMatch[] {
  // One spelling for letters with marks: some keyboards send "ạ" as "a" and a dot.
  const text = input.normalize("NFC");
  const matches: PolicyMatch[] = [];
  for (const rule of POLICY_RULES) {
    const at = matches.findIndex((m) => m.category === rule.category);
    if (at >= 0 && !matches[at]!.unread) continue;
    // A category has several rules: an English word of a later one counts for more than a word of the other lists.
    const m = firstMatch(text, rule, at >= 0);
    if (!m) continue;
    matches[at >= 0 ? at : matches.length] = {
      category: rule.category,
      severity: rule.severity,
      excerpt: text.substring(Math.max(0, m.index - 20), m.index + m.length + 20),
      ...(m.unread ? { unread: true } : {}),
    };
  }
  return matches;
}

export function worstSeverity(matches: PolicyMatch[]): PolicyMatch | null {
  if (matches.length === 0) return null;
  const order: Record<string, number> = { critical: 3, high: 2, medium: 1, low: 0 };
  return matches.reduce((a, b) => (order[a.severity] >= order[b.severity] ? a : b));
}
