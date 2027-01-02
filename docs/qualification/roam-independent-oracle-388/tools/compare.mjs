// Frozen comparison rules. These decide what counts as a match; the evaluator
// must not edit them after the freeze (see ../README.md).

// Reply fields that are scored when the expected reply carries them.
const REPLY_FIELDS = [
  'replayed', 'occurrence_status', 'membership_state', 'actual_party', 'plan_checkpoint', 'accepted_checkpoint',
  'deadline', 'next_action', 'backup_state', 'offer_state', 'actionable', 'party', 'expires', 'revision',
  'job', 'provider_acceptances', 'issued',
];
const TARGET_FIELDS = ['membership_state', 'actual_party', 'accepted_checkpoint', 'deadline'];

// Observation fields never scored: provenance and internal labels.
const OBS_SKIP = new Set(['via', 'sent', 'job', 'source']);

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const UNOBSERVABLE = '__unobservable__';

// ok / existing / replayed are one class: the command was accepted or the
// stored result returned. How a product labels them apart is AMB-22; the
// separate `replayed` flag is scored.
const outcomeClass = (r) => (r?.outcome === 'rejected' ? 'rejected' : r?.outcome ? 'accepted' : 'none');

export function compareReply(exp, act, where = 'reply') {
  const out = [];
  if (!exp) return out;
  if (exp.amb) return [{ where, path: '*', unscored: exp.amb, expected: exp, actual: act ?? null }];
  const push = (path, e, a) => {
    if (a === UNOBSERVABLE) out.push({ where, path, unobservable: true, expected: e });
    else if (!same(e, a)) out.push({ where, path, expected: e ?? null, actual: a ?? null });
  };
  push('outcome_class', outcomeClass(exp), act == null ? null : outcomeClass(act));
  if (exp.outcome === 'rejected') push('reason', exp.reason, act?.reason);
  for (const f of REPLY_FIELDS) if (f in exp) push(f, exp[f], act?.[f]);
  if ('results' in exp) {
    // Scored: exactly which filed parties the release approved. How a party
    // that was not approved is labelled is AMB-15.
    const approved = (r) => Object.entries(r?.results ?? {}).filter(([, v]) => v === 'approved').map(([k]) => k).sort();
    push('results.approved', approved(exp), act == null ? null : approved(act));
  }
  if (exp.target) for (const f of TARGET_FIELDS) push(`target.${f}`, exp.target[f], act?.target?.[f]);
  if (exp.options) {
    // Scored: which outing is offered first and that nothing ineligible is
    // shown. How many options a panel shows is not specified (AMB-15).
    const want = exp.options.map((o) => o.target);
    const got = (act?.options ?? []).map((o) => o.target);
    push('options.first', want[0] ?? null, got[0] ?? null);
    const stray = got.filter((t) => !want.includes(t));
    if (stray.length) out.push({ where, path: 'options.ineligible_shown', expected: [], actual: stray });
    if (want.length && got.length) push('options.party', exp.options[0].party, act.options[0].party);
  }
  return out;
}

function unscoredIndex(exp) {
  const paths = new Map();
  const tainted = new Map();
  for (const u of exp.unscored ?? []) {
    if (u.tainted) {
      if (!tainted.has(u.path)) tainted.set(u.path, new Set());
      tainted.get(u.path).add(u.tainted);
    } else paths.set(u.path, u.amb);
  }
  return { paths, tainted };
}

export function compareObs(exp, act, where = 'obs') {
  const out = [];
  const { paths, tainted } = unscoredIndex(exp);
  const isUnscored = (p) => {
    for (const k of paths.keys()) if (p === k || p.startsWith(`${k}.`)) return paths.get(k);
    return null;
  };
  const leaf = (path, e, a) => {
    const amb = isUnscored(path);
    if (amb) {
      if (!same(e, a)) out.push({ where, path, unscored: amb, expected: e ?? null, actual: a ?? null });
      return;
    }
    if (a === UNOBSERVABLE) return void out.push({ where, path, unobservable: true, expected: e ?? null });
    if (tainted.has(path)) {
      const t = tainted.get(path);
      if (Array.isArray(e)) {
        const strip = (xs) => (Array.isArray(xs) ? xs.filter((x) => !t.has(x)) : xs);
        if (!same(strip(e), strip(a))) out.push({ where, path, expected: strip(e), actual: strip(a) ?? null, ignoring: [...t] });
      }
      return; // a count that includes an ambiguous party is not scored
    }
    if (!same(e, a)) out.push({ where, path, expected: e ?? null, actual: a ?? null });
  };
  const record = (path, e, a) => {
    if (a === UNOBSERVABLE) return void out.push({ where, path, unobservable: true, expected: e ?? null });
    if (isUnscored(path) && (e == null || a == null)) {
      if (!same(e, a)) out.push({ where, path, unscored: isUnscored(path), expected: e ?? null, actual: a ?? null });
      return;
    }
    if (e == null && a != null) return void out.push({ where, path, expected: null, actual: a, unexpected_record: true });
    if (e != null && a == null) return void out.push({ where, path, expected: e, actual: null, missing_record: true });
    for (const k of Object.keys(e)) {
      if (OBS_SKIP.has(k)) continue;
      // An offer is scored as actionable or not; the label of a dead offer is
      // scored only in the reply to opening it.
      if (path.startsWith('offers[') && k === 'state') leaf(`${path}.actionable`, e.state === 'valid', a.state === UNOBSERVABLE ? UNOBSERVABLE : a.state === 'valid');
      else leaf(`${path}.${k}`, e[k], a[k]);
    }
  };

  if (act === UNOBSERVABLE || act == null) return [{ where, path: '*', unobservable: true }];
  for (const id of Object.keys(exp.occurrences)) record(`occurrences.${id}`, exp.occurrences[id], act.occurrences?.[id]);
  for (const id of Object.keys(exp.parties)) {
    const ap = act.parties?.[id];
    if (ap === UNOBSERVABLE) { out.push({ where, path: `parties.${id}`, unobservable: true }); continue; }
    for (const a of new Set([...Object.keys(exp.parties[id]), ...Object.keys(ap ?? {})])) record(`parties.${id}.${a}`, exp.parties[id][a], ap?.[a]);
  }
  for (const a of Object.keys(exp.calendar)) {
    for (const id of Object.keys(exp.calendar[a])) record(`calendar.${a}.${id}`, exp.calendar[a][id], act.calendar === UNOBSERVABLE ? UNOBSERVABLE : act.calendar?.[a]?.[id]);
  }
  // A confirmed calendar entry that the model does not know about is always a mismatch.
  if (act.calendar && act.calendar !== UNOBSERVABLE) {
    for (const [a, m] of Object.entries(act.calendar)) for (const [id, c] of Object.entries(m ?? {})) {
      if (c?.confirmed && !exp.calendar[a]?.[id]) out.push({ where, path: `calendar.${a}.${id}.confirmed`, expected: false, actual: true });
    }
  }
  const byOwner = (xs, key) => Object.fromEntries((Array.isArray(xs) ? xs : []).map((x) => [key(x), x]));
  const eb = byOwner(exp.backups, (b) => b.owner);
  const ab = act.backups === UNOBSERVABLE ? null : byOwner(act.backups, (b) => b.owner);
  if (ab == null && exp.backups.length) out.push({ where, path: 'backups', unobservable: true });
  else if (ab) {
    for (const k of new Set([...Object.keys(eb), ...Object.keys(ab)])) record(`backups[owner=${k}]`, eb[k], ab[k]);
    if (!same(exp.backups.map((b) => b.owner), (act.backups ?? []).map((b) => b.owner))) out.push({ where, path: 'backups.filing_order', expected: exp.backups.map((b) => b.owner), actual: (act.backups ?? []).map((b) => b.owner) });
  }
  const eo = byOwner(exp.offers, (f) => `${f.owner}->${f.target}`);
  const ao = act.offers === UNOBSERVABLE ? null : byOwner(act.offers, (f) => `${f.owner}->${f.target}`);
  if (ao == null && exp.offers.length) out.push({ where, path: 'offers', unobservable: true });
  else if (ao) for (const k of new Set([...Object.keys(eo), ...Object.keys(ao)])) record(`offers[${k}]`, eo[k], ao[k]);
  return out;
}

export const scoredMismatches = (ms) => ms.filter((m) => !m.unscored && !m.unobservable);
export const unobservable = (ms) => ms.filter((m) => m.unobservable);
export { UNOBSERVABLE };
