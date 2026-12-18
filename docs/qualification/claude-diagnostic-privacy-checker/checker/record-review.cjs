#!/usr/bin/env node
'use strict';
/**
 * record-review — freezes the human review of every value that needs one into
 * checker/dispositions.json. Each rule below states what was decided and why
 * after the matching values were read in source. The output is keyed by value,
 * so a NEW call site is never covered by an old decision: it has no entry and
 * `diagnostic-inventory.cjs --check` fails on it.
 *
 *   node checker/record-review.cjs --root ../snapshot
 */
const fs = require('node:fs');
const path = require('node:path');
const { runInventory } = require('./diagnostic-inventory.cjs');

const groups = {
  // confirmed defects
  'model-reply': { disposition: 'defect', finding: 'DP-01', why: 'Whole AI reply, derived from chat context and the recipient name.' },
  'push-token': { disposition: 'defect', finding: 'DP-02', why: 'Expo push token, or the Expo ticket message that repeats it.' },
  'typed-search': { disposition: 'defect', finding: 'DP-03', why: 'Text a person typed into a place or people search.' },
  'client-ip': { disposition: 'defect', finding: 'DP-03', why: 'Client address in clear, against the shapes-only rule of lib/clientIp.ts.' },
  'map-query': { disposition: 'defect', finding: 'DP-04', why: 'Typed query, long-press coordinates and the geocoded address in the device log of every build.' },
  'service-failure-raw': { disposition: 'defect', finding: 'DP-05', why: 'Arbitrary server message or response body, unmodified.' },
  'sms-destination': { disposition: 'defect', finding: 'DP-10', why: 'Full phone number; the mock provider is refused in production.' },
  'verified-venue': { disposition: 'defect', finding: 'DP-11', why: 'Exact GPS-verified venue, joined to the post.' },
  // content that depends on upstream text
  'crash-text': { disposition: 'conditional', finding: 'DP-08', why: 'Free text of a crash, accepted as-is.' },
  'server-message-capture': { disposition: 'conditional', finding: 'DP-09', why: 'Server message copied into a crash event.' },
  'database-error': { disposition: 'conditional', finding: 'DP-06', why: 'Database error object; its details field can quote a stored row.' },
  'error-value': { disposition: 'conditional', why: 'Thrown value; the text is whatever the thrower wrote.' },
  'error-text': { disposition: 'conditional', why: 'Error text. Constraint and column names; can quote a rejected input (22P02).' },
  'console-error-object': { disposition: 'conditional', why: 'Whole error printed with console, so the logger redact list does not apply.' },
  'handled-mobile-error': { disposition: 'conditional', why: 'Mobile device log of a handled error, all builds.' },
  'stored-reference': { disposition: 'conditional', finding: 'DP-14', why: 'Stored media value printed whole when it cannot be parsed; a foreign form can carry a signed query.' },
  'refused-statement': { disposition: 'conditional', finding: 'DP-14', why: 'First 120 characters of a refused statement about a place.' },
  // reviewed and kept
  'development-only': { disposition: 'development_only', why: 'Behind __DEV__.' },
  'counts-and-states': { disposition: 'permitted', why: 'Reviewed: counts, states, codes, capability names or configuration, no user content.' },
  'reviewed-report-object': { disposition: 'permitted', why: 'Reviewed at its declaration: a sweep or job report of counts and codes.' },
  'reviewed-vocabulary': { disposition: 'permitted', why: 'Reviewed: closed vocabulary, enum or schema-validated label.' },
  'coarse-place': { disposition: 'accepted', why: 'City or country level only, needed to diagnose a feed.' },
  'place-name-lookup': { disposition: 'accepted', why: 'Name or provider reference of a place whose photo was looked up.' },
  'trip-calendar': { disposition: 'accepted', why: 'A calendar day beside a trip or brief id; no title or note.' },
  'public-handle': { disposition: 'accepted', why: 'Public handle beside a tagging decision.' },
  'storage-object': { disposition: 'accepted', why: 'Storage path needed to remove an orphan; can embed the owner id; no signed query.' },
  'moderation-reason': { disposition: 'permitted', why: 'Reviewed: fixed choice validated by the route schema.' },
  'admin-identity': { disposition: 'accepted', why: 'Display name of the administrator who acted, next to the action.' },
  'internal-id': { disposition: 'accepted', why: 'Opaque internal id. Who may read logs, and for how long, is an owner decision.' },
  'telemetry-allowlist': { disposition: 'mitigated', why: 'Passes the module allowlist or scrubber before it is queued or stored.' },
  'audit-evidence': { disposition: 'authorized_audit', why: 'Audit or moderation record in an access-controlled table. Required evidence, kept.' },
  'reporter-setup': { disposition: 'permitted', why: 'Reporter configuration read from the environment; the value itself is not logged.' },
};

const S = (f, ...l) => ({ f, l });
const at = (v, ...specs) => specs.some((s) => v.file.endsWith(s.f) && (!s.l.length || s.l.includes(v.line)));
const rules = [
  ['model-reply', (v) => at(v, S('routes/telegraph.ts')) && v.key === 'raw'],
  ['push-token', (v) => at(v, S('lib/push.ts')) && /^(token|errMsg)$/.test(v.key)],
  ['typed-search', (v) => (at(v, S('routes/places.ts'), S('lib/foursquarePlaces.ts'), S('routes/discoverySearch.ts')) && /^(q|input)$/.test(v.key || ''))],
  ['map-query', (v) => at(v, S('app/map/index.tsx')) && v.surface === 'device_log' && v.fn === 'geocodeAndFly'],
  ['service-failure-raw', (v) => at(v, S('src/lib/serviceErrorLog.ts')) && /raw|statusText/.test(v.key || '')],
  ['sms-destination', (v) => at(v, S('phoneVerification/smsProvider.ts')) && v.key === 'to'],
  ['verified-venue', (v) => at(v, S('routes/posts.ts')) && v.key === 'venueName'],
  ['crash-text', (v) => at(v, S('routes/crashReport.ts')) && /^(errorMessage|errorStack|componentStack|timestamp)$/.test(v.key)],
  ['development-only', (v) => v.config === 'development'],
  ['crash-text', (v) => at(v, S('src/lib/crashReporter.ts'))],
  ['stored-reference', (v) => v.key === 'storedValue'],
  ['refused-statement', (v) => v.key === 'statement'],
  ['audit-evidence', (v) => v.surface === 'audit_record'],
  ['reporter-setup', (v) => v.surface === 'reporter_configuration' || at(v, S('app/_layout.tsx'))],
  ['telemetry-allowlist', (v) => v.surface === 'queued_telemetry' || v.surface === 'analytics'],
  ['public-handle', (v) => v.category === 'person_name' && at(v, S('tagging/TaggingService.ts'))],
  ['storage-object', (v) => v.category === 'url_or_path' && /^(path|storagePath|bucket)$/.test(v.key || '')],
  ['place-name-lookup', (v) => (at(v, S('routes/places.ts')) || at(v, S('lib/liveIntelligence.ts'))) && v.key === 'name'],
  ['coarse-place', (v) => v.category === 'place_text'],
  ['trip-calendar', (v) => v.category === 'calendar' && v.key !== 'rate_date'],
  ['moderation-reason', (v) => /^(reason)$/.test(v.key || '') && /request:/.test(v.origin)],
  ['admin-identity', (v) => v.key === 'adminName'],
  ['internal-id', (v) => /^(userA|userB|other|target|entries|snapshot|subject|subject_id|prior_claim_id|observation_id|entry|keys|withheld|unreached)$/.test(v.key || '') && v.side === 'server'],
  ['error-text', (v) => /^(detail|linkDetail|err|errs|message|lastError|errors)$/.test(v.key || '') || v.category === 'error_detail' || (v.key === 'reason' && /message|fallback_reason/.test(v.expr))],
  ['reviewed-report-object', (v) => v.category === 'opaque_object'],
  ['reviewed-vocabulary', (v) => /^(category|field|fieldName|tool|intent|route|verb|signal|action|act|state|from|to|next|kind|purpose|priority|tier|type|shape|task|refusal|refusalClass|trigger|screenName|where|what|read|label|newLanguage|target|targetLanguage|visibility|audience|outcome|outcomes|capability|command|metric|metrics|name|names)$/.test(v.key || '')],
  ['counts-and-states', (v) => v.side === 'server' && ['other', 'free_text', 'url_or_path', 'credential', 'calendar', 'ip_or_agent', 'opaque_object'].includes(v.category)],
];

const classRules = [
  { group: 'client-ip', match: { file: 'routes/places\\.ts$', key: '^rateKey$' } },
  { group: 'server-message-capture', match: { file: '(app/gems/\\[id\\]\\.tsx|src/services/auth\\.ts)$', surface: '^crash_event', category: '^error_' } },
  { group: 'crash-text', match: { file: 'src/lib/crashReporter\\.ts$', category: '^error_' , config: '^(all|release)$' } },
  { group: 'map-query', match: { file: 'app/map/index\\.tsx$', surface: '^device_log$', category: '^(error_object|coordinates)$', config: '^all$' } },
  { group: 'development-only', match: { config: '^development$', category: '^error_(object|message|detail)$' } },
  { group: 'audit-evidence', match: { surface: '^audit_record$', category: '^(error_object|error_message|identifier)$' } },
  { group: 'database-error', match: { side: '^server$', method: '^logger', category: '^error_object$', key: '^(err|error|reason|[a-zA-Z]*Error)$', origin: 'db:' } },
  { group: 'console-error-object', match: { side: '^server$', method: '^console', category: '^error_object$' } },
  { group: 'reviewed-vocabulary', match: { side: '^server$', category: '^error_object$', key: 'reason|Reason|why|classification|activationUrl' } },
  { group: 'error-value', match: { side: '^server$', category: '^error_object$' } },
  { group: 'error-text', match: { side: '^server$', category: '^error_message$' } },
  { group: 'handled-mobile-error', match: { side: '^mobile$', category: '^error_(object|message)$' } },
  { group: 'internal-id', match: { category: '^identifier$' } },
];

if (require.main === module) {
  const i = process.argv.indexOf('--root');
  if (i < 0) { console.error('usage: record-review.cjs --root <dir>'); process.exit(2); }
  const outFile = path.join(__dirname, 'dispositions.json');
  const inv = runInventory({ root: process.argv[i + 1] });
  const leaves = {}, open = [], byGroup = {};
  for (const r of inv.records) for (const l of r.leaves) {
    if (l.disposition !== 'needs_review') continue;
    const v = { file: r.file, line: r.line, fn: r.function, side: r.side, surface: r.surface, config: r.config, ...l };
    const hit = rules.find(([, test]) => test(v));
    if (!hit) { open.push(`${r.file}:${r.line} ${r.surface} ${l.category} ${l.key || ''}=${l.expr} <${l.origin}>`); continue; }
    leaves[l.leafId] = hit[0];
    (byGroup[hit[0]] = byGroup[hit[0]] || []).push(`${r.file.split('/').pop()}:${r.line} ${l.key || ''}=${l.expr.slice(0, 50)}`);
  }
  if (process.argv.includes('--list')) for (const g of Object.keys(byGroup).sort()) { console.log(`\n## ${g} (${byGroup[g].length})`); for (const x of byGroup[g]) console.log('  ' + x); }
  if (open.length) { for (const o of open) console.error('NO DECISION ' + o); process.exit(1); }
  const sorted = Object.fromEntries(Object.entries(leaves).sort(([a], [b]) => (a < b ? -1 : 1)));
  fs.writeFileSync(outFile, JSON.stringify({ groups, classRules, leaves: sorted }, null, 1) + '\n');
  console.log(`recorded ${Object.keys(sorted).length} reviewed values in ${Object.keys(byGroup).length} groups`);
}
