/**
 * Unit tests for the compassIntent parser.
 * Uses Node.js built-in test runner (no external deps needed).
 */
import { parseSearchIntent, intentSummary } from '../compassIntent.ts'; import { setActiveLocale } from '../../i18n/core.ts'; import { vi } from '../../i18n/catalogs/vi/index.ts'; import { zh } from '../../i18n/catalogs/zh/index.ts';

// ── Minimal test harness (node:test-compatible assert style) ──────────────────

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

type TestFn = () => void;
const tests: { name: string; fn: TestFn }[] = [];

function test(name: string, fn: TestFn) {
  tests.push({ name, fn });
}

function assertDeepEqual(actual: unknown, expected: unknown, msg?: string) {
  if (!deepEqual(actual, expected)) {
    throw new Error(
      `${msg ?? 'deepEqual failed'}\n  actual:   ${JSON.stringify(actual)}\n  expected: ${JSON.stringify(expected)}`,
    );
  }
}

function assertEqual(actual: unknown, expected: unknown, msg?: string) {
  if (actual !== expected) {
    throw new Error(`${msg ?? 'assertEqual failed'}\n  actual:   ${JSON.stringify(actual)}\n  expected: ${JSON.stringify(expected)}`);
  }
}

function assertTruthy(value: unknown, msg?: string) {
  if (!value) throw new Error(msg ?? `Expected truthy but got: ${JSON.stringify(value)}`);
}

function assertFalsy(value: unknown, msg?: string) {
  if (value) throw new Error(msg ?? `Expected falsy but got: ${JSON.stringify(value)}`);
}

// ── Time signal tests ─────────────────────────────────────────────────────────

test('detects "tonight"', () => {
  assertDeepEqual(parseSearchIntent('beach clubs tonight').timeSignal, 'tonight');
});

test('detects "tomorrow"', () => {
  assertDeepEqual(parseSearchIntent('restaurants open tomorrow').timeSignal, 'tomorrow');
});

test('detects "this weekend"', () => {
  assertDeepEqual(parseSearchIntent('things to do this weekend').timeSignal, 'this_weekend');
});

test('detects "weekend" without "this"', () => {
  assertDeepEqual(parseSearchIntent('hiking spots weekend').timeSignal, 'this_weekend');
});

test('no false positive: "tomorrowland" does not match tomorrow', () => {
  assertEqual(parseSearchIntent('tomorrowland festival').timeSignal, undefined);
});

// ── Category tests ────────────────────────────────────────────────────────────

test('detects nightlife', () => {
  assertEqual(parseSearchIntent('bars and clubs in cebu').category, 'nightlife');
});

test('detects food', () => {
  assertEqual(parseSearchIntent('best restaurant for dinner').category, 'food');
});

test('detects beach', () => {
  assertEqual(parseSearchIntent('snorkel spots near island').category, 'beach');
});

test('detects adventure', () => {
  assertEqual(parseSearchIntent('hiking trails near bali').category, 'adventure');
});

test('detects culture', () => {
  assertEqual(parseSearchIntent('visit museum or temple').category, 'culture');
});

test('no false positive: "bar" in "Barcelona" does not trigger nightlife', () => {
  // "bar" as a standalone word would trigger; city name should not
  assertEqual(parseSearchIntent('events in Barcelona').category, undefined);
});

test('nightlife wins over food for "bar"', () => {
  assertEqual(parseSearchIntent('bar hopping tonight').category, 'nightlife');
});

// ── Social signal tests ───────────────────────────────────────────────────────

test('detects solo', () => {
  assertEqual(parseSearchIntent('solo travel tips').social, 'solo');
});

test('detects group', () => {
  assertEqual(parseSearchIntent('group activities with friends').social, 'group');
});

test('detects crew', () => {
  assertEqual(parseSearchIntent('crew trip spots').social, 'crew');
});

// ── Safety boost tests ────────────────────────────────────────────────────────

test('detects safetyBoost from "safe"', () => {
  assertTruthy(parseSearchIntent('safe areas to stay').safetyBoost);
});

test('detects safetyBoost from "verified"', () => {
  assertTruthy(parseSearchIntent('verified hostels').safetyBoost);
});

test('no safetyBoost for unrelated query', () => {
  assertFalsy(parseSearchIntent('beach restaurants in cebu').safetyBoost);
});

// ── Location hint tests ───────────────────────────────────────────────────────

test('extracts city name with correct casing', () => {
  assertEqual(parseSearchIntent('things to do in cebu').locationHint, 'Cebu');
});

test('extracts multi-word city', () => {
  assertEqual(parseSearchIntent('restaurants chiang mai').locationHint, 'Chiang Mai');
});

test('returns undefined locationHint for unknown city', () => {
  assertEqual(parseSearchIntent('beaches in xyz unknowncity').locationHint, undefined);
});

test('prefers longer city match over shorter', () => {
  // "Hong Kong" should win over hypothetical single-word match
  assertEqual(parseSearchIntent('bars in hong kong tonight').locationHint, 'Hong Kong');
});

// ── Edge cases ────────────────────────────────────────────────────────────────

test('empty string returns empty object', () => {
  assertDeepEqual(parseSearchIntent(''), {});
});

test('single char returns empty object', () => {
  assertDeepEqual(parseSearchIntent('a'), {});
});

test('combined intent: category + time + location', () => {
  const intent = parseSearchIntent('nightlife tonight in cebu');
  assertEqual(intent.category, 'nightlife');
  assertEqual(intent.timeSignal, 'tonight');
  assertEqual(intent.locationHint, 'Cebu');
});

test('combined intent: beach + solo + safety', () => {
  const intent = parseSearchIntent('safe solo beach trips');
  assertEqual(intent.category, 'beach');
  assertEqual(intent.social, 'solo');
  assertTruthy(intent.safetyBoost);
});

// ── intentSummary tests ───────────────────────────────────────────────────────

test('intentSummary returns null for empty intent', () => {
  assertEqual(intentSummary({}), null);
});

test('intentSummary formats single signal', () => {
  assertEqual(intentSummary({ timeSignal: 'tonight' }), 'tonight');
});

test('intentSummary formats multiple signals', () => {
  assertEqual(
    intentSummary({ category: 'nightlife', timeSignal: 'tonight', locationHint: 'Cebu' }),
    'nightlife tonight in Cebu',
  );
});

test('intentSummary includes safety suffix', () => {
  const s = intentSummary({ category: 'food', safetyBoost: true });
  assertTruthy(s?.includes('· verified'));
});

test('intentSummary replaces underscores in timeSignal', () => {
  const s = intentSummary({ timeSignal: 'this_weekend' });
  assertEqual(s, 'this weekend');
});

// ── Vietnamese and Arabic ─────────────────────────────────────────────────────

test('reads the same intents in Vietnamese and in Arabic', () => {
  const searches: Record<string, ReturnType<typeof parseSearchIntent>> = {
    'quán ăn ở Hội An tối nay': { timeSignal: 'tonight', category: 'food' },
    'nha hang Bangkok cuoi tuan': { locationHint: 'Bangkok', timeSignal: 'this_weekend', category: 'food' },
    'chơi đêm cùng bạn bè': { category: 'nightlife', social: 'group' },
    'Bãi biển an toàn, đi một mình': { category: 'beach', social: 'solo', safetyBoost: true },
    'leo núi ngày mai': { timeSignal: 'tomorrow', category: 'adventure' },
    'bao tang': { category: 'culture' },
    'مطاعم في بانكوك الليلة': { timeSignal: 'tonight', category: 'food', locationHint: 'Bangkok' },
    'غداء غدًا': { timeSignal: 'tomorrow', category: 'food' },
    'شاطئ آمن للأصدقاء': { category: 'beach', social: 'group', safetyBoost: true },
    'الحياة الليلية نهاية الأسبوع': { timeSignal: 'this_weekend', category: 'nightlife' },
    'تسلق مع الطاقم': { category: 'adventure', social: 'crew' },
    'والمتاحف وحدي': { category: 'culture', social: 'solo' },
  };
  for (const [query, intent] of Object.entries(searches)) assertDeepEqual(parseSearchIntent(query), intent, query);
});

test('does not take a part of a name, or English, for a Vietnamese word', () => {
  for (const query of ['Hoi An', 'Hội An', 'what can I do an hour from here', 'فندق', 'khách sạn']) assertDeepEqual(parseSearchIntent(query), {}, query);
});

test('reads the same intents in Korean, whatever is written onto a word, and in Chinese, which has no spaces', () => {
  const searches: Record<string, ReturnType<typeof parseSearchIntent>> = {
    '오늘 밤 방콕에서 먹을 만한 맛집': { timeSignal: 'tonight', category: 'food', locationHint: 'Bangkok' },
    '주말에 친구랑 갈 클럽': { timeSignal: 'this_weekend', category: 'nightlife', social: 'group' },
    '혼자 가도 안전한 해변': { category: 'beach', social: 'solo', safetyBoost: true },
    '내일 등산': { timeSignal: 'tomorrow', category: 'adventure' },
    '루프탑 바': { category: 'nightlife' },
    '세부 박물관': { category: 'culture', locationHint: 'Cebu' },
    ['밤문화'.normalize('NFD')]: { category: 'nightlife' },
    '今晚在曼谷吃什么？': { timeSignal: 'tonight', category: 'food', locationHint: 'Bangkok' },
    '周末和朋友去酒吧': { timeSignal: 'this_weekend', category: 'nightlife', social: 'group' },
    '一个人去海边安全吗': { category: 'beach', social: 'solo', safetyBoost: true },
    '明天徒步': { timeSignal: 'tomorrow', category: 'adventure' },
    '京都的寺庙': { category: 'culture', locationHint: 'Kyoto' },
  };
  for (const [query, intent] of Object.entries(searches)) assertDeepEqual(parseSearchIntent(query), intent, query);
});

test('does not take a piece of a Korean or Chinese word for another word', () => {
  // 바다 is the sea and no bar, 세부 일정 a plan in detail, 회사원 an employee and no temple, 青岛 a city, 海关 the customs.
  assertDeepEqual(parseSearchIntent('밤바다'), { category: 'beach' });
  for (const query of ['세부 일정', '회사원', '크루즈', '인증샷 명소', '자연스럽게', '안녕하세요', '다낭 숙소', '青岛酒店', '海关', '罗马尼亚', '岘港机场']) assertDeepEqual(parseSearchIntent(query), {}, query);
});

test('intentSummary speaks the language of the app', () => {
  const intent = parseSearchIntent('safe food tonight in Bangkok with friends');
  setActiveLocale('vi', vi);
  try {
    assertEqual(intentSummary(intent), 'Ẩm thực · tối nay · Bangkok · theo nhóm · đã xác minh');
    assertEqual(intentSummary({}), null);
  } finally { setActiveLocale('en', null); }
  setActiveLocale('zh', zh);
  try { assertEqual(intentSummary({ category: 'food', timeSignal: 'tonight' }), '美食 · 今晚'); } finally { setActiveLocale('en', null); }
});

// ── Run all tests ─────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

for (const { name, fn } of tests) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err: unknown) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err instanceof Error ? err.message : String(err)}`);
    failed++;
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
