/**
 * The checker: from the fixture server's authoritative state (request log,
 * storage listing, database) and the app's persisted files, derive what
 * happened and assert the recovery contract. Pure; also used by the negative
 * controls, which must make it FAIL.
 */
export type Check = { name: string; ok: boolean; detail?: unknown };
export type Snapshot = { log: any[]; storage: Array<{ path: string; size: number; sha256: string }>; db: any; maxConcurrentPuts: number };
const pad = (i: number) => String(i).padStart(5, '0');
const kindOf = (route: string, method: string) =>
  /\/postcards\/drafts\//.test(route) ? 'shell' : /\/media\/upload-url$/.test(route) ? 'slot'
    : /\/upload-session\/assemble$/.test(route) ? 'assemble' : /\/upload-session$/.test(route) ? (method === 'DELETE' ? 'abandon' : 'session')
      : /\/complete$/.test(route) ? 'complete' : /^\/api\/posts\//.test(route) && method === 'DELETE' ? 'discard' : 'other';

/** Requests and bytes per phase (phases are delimited by control marks named phase:<name>). */
export function phases(log: any[]) {
  const out: Array<{ name: string; from: number; to: number }> = [];
  for (const e of log) if (e.server === 'control' && e.event === 'mark' && String(e.name).startsWith('phase:')) {
    if (out.length) out[out.length - 1]!.to = e.seq;
    out.push({ name: String(e.name).slice(6), from: e.seq, to: Infinity });
  }
  return out.map((p) => {
    const inPhase = log.filter((e) => e.seq > p.from && e.seq < p.to);
    const api: Record<string, number> = {};
    for (const e of inPhase) if (e.server === 'api' && e.event === 'begin') { const k = kindOf(e.route, e.method); api[k] = (api[k] ?? 0) + 1; }
    const puts = inPhase.filter((e) => e.server === 'storage' && e.method === 'PUT');
    const by = (ev: string) => puts.filter((e) => e.event === ev);
    const perPart = (ev: string) => by(ev).reduce<Record<string, number>>((a, e) => { const k = e.part === null ? 'whole' : String(e.part); a[k] = (a[k] ?? 0) + 1; return a; }, {});
    const sessions = inPhase.filter((e) => e.server === 'api' && e.event === 'response' && kindOf(e.route, e.method) === 'session' && e.status === 200).map((e) => ({ missing: (e.body?.missingParts ?? []).map((m: any) => m.index), received: e.body?.receivedParts ?? [], delivered: e.delivered }));
    return {
      phase: p.name, api,
      storagePuts: { begun: by('begin').length, landed: perPart('landed'), aborted: perPart('aborted'), rejected: perPart('rejected') },
      bytesReceived: by('landed').reduce((a, e) => a + e.bytes, 0) + by('aborted').reduce((a, e) => a + (e.bytesReceived ?? 0), 0),
      bytesLanded: by('landed').reduce((a, e) => a + e.bytes, 0),
      undeliveredResponses: inPhase.filter((e) => e.event === 'response' && e.delivered === false).map((e) => (e.server === 'api' ? kindOf(e.route, e.method) : `part ${e.part}`)),
      sessions,
    };
  });
}

export type Expect = {
  /** paused = not terminal and marked retryable; pending = not terminal (e.g. killed mid-run, never paused). */
  outcome: 'done' | 'failed' | 'cancelled' | 'paused' | 'pending';
  /** Phase name whose part PUTs must be exactly the parts its sessions listed missing (default: every phase after the first). */
  onlyMissingAfter?: string[];
  /** Exact landed-part counts expected in a phase (e.g. { relaunch: {} } = nothing re-sent). */
  partsInPhase?: Record<string, Record<string, number>>;
  publication?: 'one' | 'none';
  discarded?: boolean;
};

export function checkCase(input: {
  manifest: any; snap: Snapshot; jobId: string; user: 'A' | 'B'; userId: string; expect: Expect;
  job: any | null; native?: any; counters?: any; staged?: Array<{ name: string }>; kills?: any[];
  unrelated?: Array<{ name: string; before: string | null; after: string | null }>;
  foreignUsers?: string[]; crossOwnerFrom?: number;
}): { facts: any; checks: Check[]; ok: boolean } {
  const { manifest, snap, jobId, expect } = input;
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail?: unknown) => checks.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
  const receipts = (snap.db.shellReceipts ?? []).filter((r: any) => r.request_key === jobId);
  const postId: string | null = receipts[0]?.post_id ?? input.job?.postId ?? null;
  const post = (snap.db.posts ?? []).find((p: any) => p.id === postId) ?? null;
  const media = (snap.db.media ?? []).filter((m: any) => m.post_id === postId);
  const passport = (snap.db.passport ?? []).filter((p: any) => p.post_id === postId).reduce((a: number, p: any) => a + p.n, 0);
  const slotPath: string | null = media[0]?.storage_path ?? null;
  const slotLog = snap.log.filter((e) => slotPath && typeof e.path === 'string' && e.path.startsWith(slotPath));
  const landedParts = slotLog.filter((e) => e.server === 'storage' && e.event === 'landed' && e.part !== null);
  const completeIds = new Set(snap.log.filter((e) => e.server === 'api' && e.event === 'begin' && /\/complete$/.test(e.route ?? '')).map((e) => e.request));
  const assembleIds = new Set(snap.log.filter((e) => e.server === 'api' && e.event === 'begin' && /\/assemble$/.test(e.route ?? '')).map((e) => e.request));
  const objectWrites = slotLog.filter((e) => e.server === 'storage-api' && e.op === 'upload' && e.path === slotPath);
  const assembleWrites = objectWrites.filter((e) => assembleIds.has(e.writer));
  const completeWrites = objectWrites.filter((e) => completeIds.has(e.writer));
  const ph = phases(snap.log);
  const facts = { postId, postStatus: post?.status ?? null, mediaCount: post?.media_count ?? null, mediaRows: media.map((m: any) => ({ status: m.processing_status, moderation: m.moderation_status, size: Number(m.file_size_bytes) })), passport, shellReceipts: receipts.length, slotPath, phases: ph, assembleWrites: assembleWrites.map((e) => e.sha256), completeWrites: completeWrites.length, jobStage: input.job?.stage ?? null, jobError: input.job?.lastError ?? null, maxConcurrentPuts: snap.maxConcurrentPuts };

  const live = input.job?.stage !== undefined && !['done', 'failed', 'cancelled'].includes(input.job.stage);
  check('job reached the expected outcome', expect.outcome === 'paused' ? live && input.job.retryable === true : expect.outcome === 'pending' ? live : input.job?.stage === expect.outcome, { stage: input.job?.stage, retryable: input.job?.retryable, lastError: input.job?.lastError });
  check('exactly one shell receipt for the job', receipts.length === 1, receipts.length);
  if (expect.publication === 'one' || expect.outcome === 'done') {
    check('one active post with one counted photo', post?.status === 'active' && post?.media_count === 1, { status: post?.status, mediaCount: post?.media_count });
    check('one durable media receipt: a single ready+approved slot of the declared size', media.length === 1 && media[0].processing_status === 'ready' && media[0].moderation_status === 'approved' && Number(media[0].file_size_bytes) === manifest.size, facts.mediaRows);
    check('one Passport entry', passport === 1, passport);
    // Resumable: the assembled object. Single transport: the one whole-file PUT that landed.
    const wholePuts = slotLog.filter((e) => e.server === 'storage' && e.event === 'landed' && e.part === null);
    const stored = assembleWrites.length ? assembleWrites : wholePuts;
    check('stored object equals the original file byte for byte', stored.length >= 1 && stored.every((e) => e.sha256 === manifest.sha256 && e.bytes === manifest.size), { via: assembleWrites.length ? 'assemble' : 'whole PUT', writes: stored.map((e) => [e.bytes, e.sha256.slice(0, 16)]) });
    check('single completion effect (one processed re-store by /complete)', completeWrites.length === 1, completeWrites.length);
    const leftovers = snap.storage.filter((o) => slotPath && o.path.startsWith(`${slotPath}.parts/`));
    check('no parts left beside the published object', leftovers.length === 0 && snap.storage.some((o) => o.path === slotPath), leftovers.map((o) => o.path.split('/').pop()));
  }
  if (expect.publication === 'none') {
    check('nothing published', !media.some((m: any) => m.processing_status === 'ready') && passport === 0, facts.mediaRows);
  }
  if (expect.outcome === 'cancelled' && slotPath) {
    // An explicit cancel abandons the session: its parts go now, not at the server's sweep hours later.
    const left = snap.storage.filter((o) => o.path.startsWith(`${slotPath}.parts/`));
    check('an explicit cancel leaves no parts on the server', left.length === 0, left.map((o) => `${o.path.split('/').pop()} ${o.size}`));
  }
  if (expect.discarded !== undefined) check(expect.discarded ? 'shell discarded' : 'shell kept', expect.discarded ? post?.status === 'deleted' : post?.status === 'active', post?.status);
  // Every part that ever landed carried exactly the original bytes of its range.
  const wrong = landedParts.filter((e) => e.sha256 !== manifest.parts[e.part]?.sha256 || e.bytes !== manifest.parts[e.part]?.size);
  check('every landed part equals its original byte range', wrong.length === 0, wrong.map((e) => e.part));
  // Recovery transfers only what the server listed as missing (or invalid).
  for (const p of ph.slice(1)) {
    if (expect.onlyMissingAfter && !expect.onlyMissingAfter.includes(p.phase)) continue;
    const listed = new Set(p.sessions.flatMap((s) => s.missing));
    const sent = Object.keys(p.storagePuts.landed).concat(Object.keys(p.storagePuts.aborted)).filter((k) => k !== 'whole').map(Number);
    if (p.sessions.length) check(`phase ${p.phase}: parts sent ⊆ parts the server listed missing`, sent.every((i) => listed.has(i)), { sent, listed: [...listed] });
  }
  for (const [phase, want] of Object.entries(expect.partsInPhase ?? {})) {
    const got = ph.find((p) => p.phase === phase)?.storagePuts.landed ?? null;
    check(`phase ${phase}: landed parts exactly ${JSON.stringify(want)}`, JSON.stringify(got) === JSON.stringify(want), got);
  }
  // Cross-owner: nobody else touched this user's slot; no request ran on a revoked session.
  const others = snap.log.filter((e) => slotPath && typeof e.path === 'string' && e.path.startsWith(slotPath) && e.server === 'storage' && e.user !== input.user);
  check("no other traveler's request touched this slot", others.length === 0, others.length);
  const lateRevoked = snap.log.filter((e) => e.server === 'api' && e.event === 'response' && /:revoked$/.test(e.user ?? '') && e.status >= 200 && e.status < 300);
  check('no request succeeded on a signed-out session', lateRevoked.length === 0, lateRevoked.map((e) => `${e.method} ${e.route}`));
  if (input.crossOwnerFrom !== undefined) {
    const after = snap.log.filter((e) => e.seq > input.crossOwnerFrom! && ((e.server === 'storage' && e.user === input.user && e.method === 'PUT' && e.event !== 'aborted') || (e.server === 'api' && e.event === 'begin' && (e.user === input.user || e.user === `${input.user}:revoked`))));
    check(`no ${input.user} work while signed out`, after.length === 0, after.map((e) => `${e.server} ${e.event} ${e.route ?? e.part}`));
  }
  if (input.unrelated) for (const u of input.unrelated) check(`unrelated entry preserved: ${u.name}`, u.before === u.after, u.after === null ? 'missing' : u.before === u.after ? 'identical' : 'changed');
  if (input.native) {
    check('native quiescent: no tasks, service stopped, notification gone', input.native.engine.tasks === 0 && input.native.running === false && input.native.notification.visible === false, { tasks: input.native.engine.tasks, running: input.native.running, notification: input.native.notification.visible });
    check('bounded native workers (≤3 concurrent PUTs)', input.native.engine.maxConcurrent <= 3 && snap.maxConcurrentPuts <= 3, { engine: input.native.engine.maxConcurrent, server: snap.maxConcurrentPuts });
  }
  if (input.counters) {
    const l = input.counters.nativeListeners;
    check('JS released native listeners and auth subscriptions', l.onUploadProgress === 0 && l.onUploadCancelled === 0 && input.counters.authSubscriptions === 0, { listeners: l, auth: input.counters.authSubscriptions });
    check('no lifetime timers left running', !input.counters.activeResources?.Timeout, input.counters.activeResources);
  }
  if (input.staged && postId && media[0]) {
    const key = `${postId}~${media[0].id}`; // resumableUpload.slotOwnerKey for uuid ids
    const mine = input.staged.filter((s) => s.name.startsWith(`media-upload-part.${key}.`));
    check('no staged copy of a finished slot remains after the sweep', ['done', 'failed', 'cancelled'].includes(input.job?.stage) ? mine.length === 0 : true, { key, staged: mine.map((s) => s.name) });
  }
  if (input.kills) for (const k of input.kills) check(`killed pid ${k.pid} is gone (${k.kind})`, k.aliveAfter === false && k.exitObserved === true, k);
  return { facts, checks, ok: checks.every((c) => c.ok) };
}
