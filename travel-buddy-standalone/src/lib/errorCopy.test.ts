/**
 * errorCopy — the domain-neutral "never show a machine string" rule.
 *
 * The cases below are not invented: each is a string some service in this repo
 * actually puts into `error`, cited by file and line.
 *
 * Run via: node --import tsx/esm --test src/lib/errorCopy.test.ts
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { errorCopy, isMachineString, staffErrorCopy, UNCONFIRMED_CHANGE } from './errorCopy.ts'; import { speaking } from '../i18n/testing/speaking.ts';

const FALLBACK = 'Could not block user';

describe('isMachineString', () => {
  it('flags the shapes services in this repo really produce', () => {
    // services/rentABuddy.ts apiFetch — a bare server code
    assert.equal(isMachineString('verification_unavailable'), true);
    assert.equal(isMachineString('db_error'), true);
    // services/tagging.ts:31 — `?? \`HTTP ${res.status}\``
    assert.equal(isMachineString('HTTP 403'), true); assert.equal(isMachineString('API 503'), true);
    // services/hashtag.ts:28, tripCrewLocation.ts:84 — `?? res.statusText`
    assert.equal(isMachineString('Forbidden'), true);
    assert.equal(isMachineString('Not Found'), true);
    assert.equal(isMachineString('Internal Server Error'), true);
    // services/hashtag.ts:32 — `String(err)`
    assert.equal(isMachineString('TypeError: Network request failed'), true);
    assert.equal(isMachineString(''), true);
    assert.equal(isMachineString('   '), true);
  });

  it('does NOT flag real copy', () => {
    for (const s of [
      'You are not a member of this context.',
      'This buddy is not available on that date.',
      'Your account is currently restricted from sending messages.',
    ]) {
      assert.equal(isMachineString(s), false, s);
    }
  });
});

describe('errorCopy', () => {
  it('replaces every machine string with the caller\'s sentence', () => {
    for (const s of ['db_error', 'HTTP 500', 'Forbidden', 'Not Found', 'TypeError: x failed']) {
      assert.equal(errorCopy(s, FALLBACK), FALLBACK, s);
    }
  });

  it('passes real copy through untouched', () => {
    const real = 'You cannot message this user.';
    assert.equal(errorCopy(real, FALLBACK), real);
  });

  it('says in the language of the app what the phone says in English about a lost connection', async () => {
    for (const s of ['Network request failed', 'Failed to fetch', 'Load failed']) {
      assert.equal(errorCopy(s, FALLBACK), `${FALLBACK}. Check your connection.`);
      assert.equal(await speaking('vi', () => errorCopy(s, 'Không thể tải.')), 'Không thể tải. Hãy kiểm tra kết nối.');
      assert.equal(await speaking('ar', () => errorCopy(s, 'تعذّر التحميل')), 'تعذّر التحميل. يُرجى التحقق من الاتصال.');
      assert.equal(await speaking('ko', () => errorCopy(s, '불러오지 못했어요.')), '불러오지 못했어요. 인터넷 연결을 확인해 주세요.');
      for (const said of ['无法加载。', '无法加载']) assert.equal(await speaking('zh', () => errorCopy(s, said)), '无法加载。请检查网络连接。');
      for (const [locale, named] of [['ko', '저장하려면 인터넷 연결이 필요해요.'], ['zh', '需要网络连接才能保存。']] as const) assert.equal(await speaking(locale, () => errorCopy(s, named)), named, 'it names the connection already');
      assert.equal(await speaking('zh', () => errorCopy(s, '没有听清楚，请重试。')), '没有听清楚，请检查网络连接，然后重试。');
      // Thai has no full stop: a space ends the sentence. One that only names a next try in its middle keeps it.
      for (const [locale, said, shown] of [
        ['th', 'โหลดไม่ได้', 'โหลดไม่ได้ ตรวจสอบการเชื่อมต่อของคุณ'], ['th', 'โหลดไม่ได้ โปรดลองอีกครั้ง', 'โหลดไม่ได้ ตรวจสอบการเชื่อมต่อของคุณแล้วลองอีกครั้ง'],
        ['ja', '読み込めませんでした', '読み込めませんでした。接続を確認してください。'], ['ja', '読み込めませんでした。しばらくしてからもう一度お試しください。', '読み込めませんでした。接続を確認して、もう一度お試しください。'],
        ['es', 'No se pudo cargar', 'No se pudo cargar. Comprueba tu conexión.'], ['pt', 'Não foi possível carregar', 'Não foi possível carregar. Verifique sua conexão.'], ['fr', 'Chargement impossible', 'Chargement impossible. Vérifiez votre connexion.'],
      ] as const) assert.equal(await speaking(locale, () => errorCopy(s, said)), shown, said);
    }
    const ours = 'Bạn không thể nhắn tin cho người này.';
    assert.equal(await speaking('vi', () => errorCopy(ours, FALLBACK)), ours);
  });

  it('takes a sentence without a space for a sentence where the language writes it so, and a code still for a code', async () => {
    for (const [locale, said] of [['zh', '这位旅伴当天没有空。'], ['ko', '취소됐어요.'], ['ja', 'このバディはその日は対応できません。'], ['th', 'บัดดี้คนนี้ไม่ว่างในวันนั้น'], ['fr', 'Cette idée n’est plus à jour.'], ['es', 'Hay un plan idéntico.']] as const) {
      assert.equal(await speaking(locale, () => errorCopy(said, FALLBACK)), said);
      assert.equal(await speaking(locale, () => errorCopy(new Error(said), FALLBACK)), said);
      assert.equal(await speaking(locale, () => errorCopy('feature_disabled', FALLBACK)), FALLBACK);
    }
  });

  it('uses generic copy when the caller gives no fallback', () => {
    const generic = errorCopy('db_error');
    assert.ok(/\s/.test(generic) && generic.length > 15);
    assert.notEqual(generic, 'db_error');
    assert.equal(errorCopy(null), generic);
    assert.equal(errorCopy(undefined), generic);
  });

  it('carries NO domain wording — the Rent-a-Buddy map must not leak here', () => {
    // A block/report flow answering feature_disabled must never tell the user
    // about Rent a Buddy. This is why the map lives in the Rent-a-Buddy module
    // and this function stays neutral.
    for (const code of ['feature_disabled', 'verification_unavailable', 'waitlist_only']) {
      const copy = errorCopy(code, FALLBACK);
      assert.equal(copy, FALLBACK, code);
      assert.doesNotMatch(copy, /Rent a Buddy/i);
    }
  });
});

/** What the server, iOS, Android, the browsers and the libraries really say. */
const MACHINE = [
  'feature_disabled', 'HTTP 404', 'API 404', 'http_500', 'HTTP_500', 'Forbidden', 'Not Found', 'Not found.', 'TypeError: Network request failed',
  'Load failed', 'Network request failed', 'Network request timed out', 'Failed to fetch', 'Failed to fetch (api.example.com)',
  'NetworkError when attempting to fetch resource.', 'The Internet connection appears to be offline.', 'The network connection was lost.',
  'The request timed out.', 'Could not connect to the server.', 'A server with the specified hostname could not be found.',
  'Unable to resolve host "x.y": No address associated with hostname', 'Failed to connect to /10.0.0.2:443', 'timeout',
  'Software caused connection abort', 'Connection reset', 'unexpected end of stream on com.android.okhttp.Address@1',
  'java.net.SocketTimeoutException: timeout', 'Aborted', 'The operation was aborted.', 'The user aborted a request.', 'signal timed out',
  'signal is aborted without reason', 'This operation was aborted', 'Network error', 'network_error', 'JSON Parse error: Unexpected character: <',
  'JSON Parse error: Unexpected end of input', "Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON", 'Unexpected end of JSON input',
  "undefined is not an object (evaluating 'a.b')", "Cannot read property 'x' of undefined", "Cannot read properties of undefined (reading 'x')",
  'x is not a function', 'Date value out of bounds', "Property 'x' doesn't exist", 'Maximum call stack size exceeded',
  'duplicate key value violates unique constraint "x"', 'new row violates row-level security policy for table "x"', 'permission denied for table x',
  "Could not find the table 'public.x' in the schema cache", 'JSON object requested, multiple (or no) rows returned',
  'Cannot coerce the result to a single JSON object', 'JWT expired', 'Invalid Refresh Token: Refresh Token Not Found', 'Auth session missing!',
  'Service client not ready', 'service client unavailable', 'Invalid tripId', 'Invalid ID', 'Invalid trip id.', 'Missing token',
  'At most 100 messageIds per request', 'Upload failed (HTTP 500)', 'Could not open your archive (404).', 'Request failed (503)', 'Request failed with status code 500', 'updatePlanItem 500', 'city is required',
  'title: String must contain at least 1 character(s)', 'Storage not configured', 'A secure API origin is required.', 'Unknown error',
  'An unexpected error', 'The operation couldn’t be completed. (NSURLErrorDomain error -1009.)',
  "Calling the 'start' function has failed\n→ Caused by: The network connection was lost.",
  'INTERNAL_API_SECRET is not set; internal endpoints are disabled', 'Near Me requires X-User-Lat and X-User-Lng headers', 'unauthorized', 'DB error',
  'Post ID is required', '',
];
/** Written for a person, by the server or by a service of this app, although some of it looks technical. */
const GOOD = [
  // The event editor knows a refused link by the first two words of these, after they passed through here.
  'Ticket URL must be an https link', 'Ticket URL is not a valid URL', 'Ticket URL host is not on the allowlist (eventbrite.com, lu.ma)',
  'You are not a member of this context.', 'This buddy is not available on that date.', 'Your account is currently restricted from sending messages.',
  'Request timed out. Try again.', 'The signed-in account changed. Reload to continue.', 'A database error occurred. Please try again.',
  'An unexpected error occurred.', 'ID verification is required to book in this location. Please verify your ID to continue.',
  'Invalid login credentials', 'Invalid username', 'Email not confirmed', 'User already registered', 'Password should be at least 6 characters.',
  'For security purposes, you can only request this after 43 seconds.',
  'nightlife bookings require both you and the Buddy to be verified. Please complete identity verification.', 'Trip not found', 'Event not found',
  'You already reported @some_one.', 'iPhone photos of this kind cannot be read.', 'The header image could not be saved.',
  'Boarding time must fall between arrival and departure', 'Too many uploads — please wait a moment and try again.',
  'Network error. Please try again.', "Couldn't reach Portava. Check your connection and try again.",
  'You must be at least 18 years old to use this app.', 'Cannot invite yourself', 'Only the owner can archive a trip',
  'Your booking note contains content that violates Rent a Buddy policy. Please review our policy and try again.',
  'This image is on your bucket list already.', 'A trip can have at most 200 stops.', 'Only 3 of 500 seats are left.',
];

describe('a person never reads a code', () => {
  for (const text of MACHINE) it(`replaces ${JSON.stringify(text)}`, () => {
    const said = errorCopy(text, 'Your reports could not be loaded. Try again.');
    assert.match(said, /^Your reports could not be loaded\. (?:Try again\.|Check your connection and try again\.)$/);
    assert.equal(errorCopy(new Error(text), 'Your reports could not be loaded. Try again.'), said, 'an error says the same');
  });
  for (const text of GOOD) it(`keeps ${JSON.stringify(text)}`, () => assert.equal(errorCopy(text, 'x'), text));

  it('names a missing connection, once, and keeps what the sentence says', () => {
    const offline = (said?: string, unanswered?: string) => errorCopy('Network request failed', said, unanswered);
    assert.equal(offline('Your reports could not be loaded.'), 'Your reports could not be loaded. Check your connection.');
    assert.equal(offline('Please try again.'), 'Check your connection and try again.');
    assert.equal(offline("Couldn't reach Portava. Check your connection and try again."), "Couldn't reach Portava. Check your connection and try again.");
    assert.equal(offline(''), 'Check your connection.');
    assert.equal(offline('Your change was not saved.', UNCONFIRMED_CHANGE), UNCONFIRMED_CHANGE);
    assert.equal(errorCopy('db_error', 'Your change was not saved.', UNCONFIRMED_CHANGE), 'Your change was not saved.', 'a refusal is an answer');
  });

  it('answers at once, however long the text is', () => {
    const long = 'a'.repeat(5000);
    for (const text of [`Invalid ${long}!`, `Missing ${long}-${long}!`, `Invalid ${'a '.repeat(2500)}!`, `HTTP${' status'.repeat(700)}!`, `${'a_'.repeat(2500)}!`, `${'java.'.repeat(1000)}!`, `property '${long}`]) {
      const start = performance.now();
      errorCopy(text, 'x');
      assert.ok(performance.now() - start < 200, text.slice(0, 20));
    }
  });
});

describe('staffErrorCopy', () => {
  it("keeps a sentence that names a table or a flag, but no bare code, status or missing answer", () => {
    for (const kept of ['Ban write failed: duplicate key value violates unique constraint "x". Nothing is in force — retry.', "Flag 'x_y' not found"]) assert.equal(staffErrorCopy(kept, 'x'), kept);
    for (const text of ['forbidden', 'HTTP 500', 'db_error', 'TypeError: x is not a function', '']) assert.equal(staffErrorCopy(text, 'The flag was not changed.'), 'The flag was not changed.', text);
    assert.equal(staffErrorCopy('Network request failed', 'The flag was not changed.'), 'The flag was not changed. Check your connection.');
  });
});
