/**
 * errorCopy — never show a user a string that was not written for them.
 *
 * Domain-NEUTRAL on purpose. bookingErrorCopy() carries Rent-a-Buddy's copy map
 * and delegates here for the general case; this module must stay free of any
 * domain's wording, because reusing a domain map across features is how a user
 * blocking someone ends up reading "Rent a Buddy isn't open yet."
 *
 * ## What actually leaks
 *
 * Services in this app build their `error` and `message` strings in several
 * ways, and only some of them are human copy:
 *
 *   - `(body as any).message ?? 'Failed to block user'`  → human. Fine.
 *   - the same, when the server had no sentence           → its code, "feature_disabled"
 *   - `(body as any).message ?? \`HTTP ${res.status}\``   → "HTTP 403", "API 404"
 *   - `(body as any)?.message ?? res.statusText`         → "Forbidden", "Not Found"
 *   - `String(err)`                                      → "TypeError: Network request failed"
 *   - `err.message` of a request that got no answer      → "Load failed", "Network request failed"
 *   - a check of the server's own input                  → "Invalid tripId", "city is required"
 *
 * All but the first are machine strings. This function replaces them with the
 * caller's own sentence and passes real copy through untouched. It decides
 * what NOT to show; the caller decides what to show instead.
 *
 * A caller that acts on a code compares it first and turns it into words after.
 * The caller's sentence stands for every failure, so it says what did not
 * happen ("Your reports could not be loaded.") and never guesses why.
 */

const GENERIC_ERROR = "Something went wrong. Please try again.";

/** For a change that may have been made although its answer never came: "was not saved" would be a guess. */
export const UNCONFIRMED_CHANGE = 'We could not confirm this. Check your connection, then look before you try again.';

/**
 * HTTP status texts, which arrive via `res.statusText` and read as English
 * while telling a user nothing. Listed explicitly rather than guessed at by
 * shape — "Not Found" is two capitalised words and so is a lot of real copy.
 */
const HTTP_STATUS_TEXTS = new Set([
  'bad request', 'unauthorized', 'payment required', 'forbidden', 'not found',
  'method not allowed', 'not acceptable', 'request timeout', 'conflict', 'gone',
  'payload too large', 'unsupported media type', 'unprocessable entity',
  'too many requests', 'internal server error', 'not implemented',
  'bad gateway', 'service unavailable', 'gateway timeout',
]);

/** `String(err)` keeps the name of the class: "TypeError: …", "java.io.IOException: …". */
const CLASS_NAME = /^[\w.$]*(?:Error|Exception):\s*/;

/** No answer came back, in the words of iOS, Android, the browsers and this app's own requests. */
const NO_ANSWER = new RegExp('^(?:' + [
  'network request (?:failed|timed out)', 'network[ _]?error(?:$| when attempting)', 'network[ _](?:unreachable|failed|timeout)$',
  '(?:failed to fetch|load failed|fetch failed)(?:$| \\()', '(?:request[ _])?timeout$', 'offline$',
  '(?:the |this )?(?:request|operation|connection|signal) (?:has )?timed out$', 'the operation was aborted due to timeout$',
  'the internet connection appears to be offline', 'the network connection was lost', 'could not connect to the server',
  'a server with the specified hostname', 'an ssl error', 'unable to resolve host', 'failed to connect to (?:/|[\\w-]+\\.\\w)',
  '(?:software caused )?connection (?:abort|reset|refused|closed by)', 'unexpected end of stream', 'socket hang up', 'E(?:CONN\\w+|NOTFOUND|TIMEDOUT)\\b',
].join('|') + ')', 'i');

/** What JavaScript, the platform or a library says about itself. */
const OF_A_LIBRARY: readonly RegExp[] = [
  /^(?:the |this )?(?:(?:user|operation|request|fetch request|signal) )?(?:(?:is|was|has been) )?(?:aborted|cancell?ed)(?: a request| without reason)?$/i,
  /\bJSON (?:parse|input|data|object)|\bvalid JSON|\bunexpected (?:token|end of|character)/i,
  /\b(?:undefined|null) is not\b|\b(?:of|or|convert) (?:undefined|null)\b|\bis not (?:a function|defined|iterable|an object|a constructor)\b|cannot read propert|^property '.*' doesn't exist|find variable|call stack|out of bounds/i,
  /\bnative (?:module|dependenc)|caused by:|^calling the '|^call to function|ErrorDomain\b|\w:\/\//i,
];

/** What the server, the database or a service of this app says to a developer. */
const OF_A_DEVELOPER: readonly RegExp[] = [
  /\b(?:http|api|status)(?: (?:status|code)){0,2}[ _:#]{0,3}[1-5]\d\d\b|\([45]\d\d\)$/i, // "Upload failed (HTTP 500)", "Could not open your archive (404)."
  /\bschema\b|\bviolates (?:unique|foreign|check|exclusion|not-null|row)\b|row-level|\b(?:foreign|duplicate|unique) key\b|\bUUIDs?\b|\bJWT\b|\bJWS\b|\bSQL|\bsupabase\b|\b(?:bucket|object) not found|refresh token|session missing|\bDB\b|\bmigration \d|multiple \(or no\) rows/i,
  /\bservice client\b|\bAPI\b|\bJSON\b|\bundefined\b|\bnull\b|\bNaN\b|\b(?:not |un)configured\b|\bAuthorization\b|-\w+ headers?\b|\bpayload\b|\bcursor\b|\benvelope\b|\bbearer\b|\b(?:not |un)authenticated\b|^session changed$|\bplaintext\b|\b(?:write|query) failed\b|\b(?:GET|POST|PUT|PATCH|DELETE) \//i,
  /\bids?\b|\bIDs\b|\b(?:[Pp]ost|[Pp]lace|[Rr]eport|[Mm]essage|[Ee]vent|[Uu]ser|[Tt]rip|[Tt]hread) ID\b/, // not "ID verification", not "your ID"
  /(?:^|[^@/.\w])[a-z]{2,}(?:(?:_[a-z0-9]+)+\b|[A-Z])|\b[A-Z]{2,}_[A-Z_]+\b/, // a name out of the code: `trip_id`, `tripId`, `FLAG_NAME`; not "@some_one", not "iPhone"
  /^(?:invalid|missing) (?!(?:login|sign-in|username|email|phone|password|credentials|code|verification)\b)[\w-]+(?: [\w-]+){0,3} ?$/i, // "Invalid request", "Missing token"
  /^(?:an? )?(?:unknown|unexpected|internal)(?: server)? error$/i,
  /^[a-z](?![A-Z])(?![\s\S]*[.!?] [A-Z])/, // no sentence begins like this: "city is required", "new row violates …"
];

const plain = (value: string) => value.trim().replace(/\.$/, '');

/** A bare code, a status, an error class, a missing answer, or a library's own words. */
function isBare(text: string): boolean {
  return !/\s/.test(text) || HTTP_STATUS_TEXTS.has(text.toLowerCase()) || CLASS_NAME.test(text) || NO_ANSWER.test(text)
    || /^(?:http|api|status) \d{3}$/i.test(text) || OF_A_LIBRARY.some((shape) => shape.test(text));
}

/** True when `value` is a machine string rather than something written for a user. */
export function isMachineString(value: string): boolean {
  const text = plain(value);
  return isBare(text) || OF_A_DEVELOPER.some((shape) => shape.test(text));
}

/** The caller's sentence, with what a person can do when the request got no answer. */
function withoutAnswer(said: string): string {
  if (/\bconnection\b/i.test(said)) return said;
  const kept = said.replace(/(^|[.!?…]\s+)(?:please )?try again(?: later| in a moment| in a few minutes)?[.!]?$/i, '$1').trim();
  if (kept !== said.trim()) return `${kept}${kept ? ' ' : ''}Check your connection and try again.`;
  return kept ? `${kept}${/[.!?…]$/.test(kept) ? '' : '.'} Check your connection.` : 'Check your connection.';
}

const textOf = (value: unknown): string => {
  const text = typeof value === 'object' && value !== null ? (value as { message?: unknown }).message : value;
  return typeof text === 'string' ? text.trim() : '';
};

/**
 * Human copy for an arbitrary service error string, or for what a call threw.
 *
 * `fallback` is the caller's own sentence for "nothing usable came back". Call
 * sites that already have one keep it — this function's job is only to ensure a
 * machine string is never what a user reads, not to decide the wording. When no
 * answer came at all, the caller's sentence also says to check the connection,
 * or `unanswered` is said instead (see UNCONFIRMED_CHANGE).
 * A caller whose text is complete by itself passes '' and adds what comes back.
 */
export function errorCopy(value: unknown, fallback?: string, unanswered?: string): string {
  const generic = fallback ?? GENERIC_ERROR;
  const text = textOf(value);
  if (NO_ANSWER.test(plain(text).replace(/^[\s\S]*caused by: /i, '').replace(CLASS_NAME, ''))) return unanswered ?? withoutAnswer(generic);
  return isMachineString(text) ? generic : text;
}

/**
 * The same for the staff's own pages. Their work IS the flags, tables and records, so a sentence that names one is kept
 * ("Ban write failed … Nothing is in force — retry."). A bare code, a status or a missing answer is replaced here too.
 */
export function staffErrorCopy(value: unknown, fallback?: string, unanswered?: string): string {
  const text = textOf(value);
  return isBare(plain(text)) ? errorCopy(value, fallback, unanswered) : text;
}
