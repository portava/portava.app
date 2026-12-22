// Roam independent reference model (roadmap 388).
//
// Written from the product requirements only (see ../REQUIREMENTS.md for the
// numbered rules R-xx cited in the comments, and ../PROVENANCE.md for sources).
// No product code, earlier oracle, earlier scenario or earlier result was read.
//
// The model is a pure, deterministic state machine over a logical clock in
// "ticks". All deadlines are exclusive: an action bound by deadline D is valid
// only while now < D (R-02).

export const MODEL_VERSION = '1.0.0';

// Values the requirements label as reference or fixture settings. They are the
// only bindable parameters (see ../README.md "Parameter binding").
export const DEFAULT_PARAMS = Object.freeze({
  HOLD_CAP: 6, // R-23 host-issued hold duration cap
  RECONFIRM_CAP: 10, // R-30 reconfirmation hold cap after a meeting move
  EARLY_RESERVE: 2, // R-51 public seats protected from early backup
  LASTCALL_OFFER_TTL: 6, // R-63 offer lifetime after send
  LASTCALL_WALKUP_BUFFER: 1, // R-62 walk-up seat protected from assisted parties
  LASTCALL_BASE_ENTRY_MIN: 3, // R-64 ordinary entry minimum when no bulletin applies
});

// Self-test only. A deliberately wrong variant of one rule, used by
// tools/selftest.mjs to prove that the journeys and the comparator notice the
// defect. MUTANT is never set when expected results are generated.
const mut = (w, name) => w.params.MUTANT === name;

const ADMITTED = new Set(['approved', 'checked_in']);
const CURRENT = new Set(['pending', 'waitlisted', 'held', 'approved', 'reconfirm', 'checked_in']);

export function createWorld(fixture, params = {}) {
  const w = {
    params: { ...DEFAULT_PARAMS, ...params },
    now: fixture.now ?? 0,
    seq: 0,
    occ: {},
    people: {},
    receipts: {},
    links: {},
    tickets: [],
    releases: {},
    offers: [],
    provider: {},
  };
  for (const [id, p] of Object.entries(fixture.people ?? {})) {
    w.people[id] = { consent_early: !!p.consent_early, consent_late: !!p.consent_late };
  }
  for (const o of fixture.occurrences) {
    w.occ[o.id] = {
      id: o.id,
      city: o.city ?? 'city-1',
      venue: o.venue ?? 'venue-1',
      tag: o.tag ?? 'walk',
      hosts: [...o.hosts],
      capacity: o.capacity,
      start: o.start,
      end: o.end,
      request_until: o.request_until,
      decision_until: o.decision_until,
      meet_until: o.meet_until,
      waitlist: !!o.waitlist,
      late_admission: o.late_admission ?? true,
      public: o.public ?? true,
      open: true,
      started: false,
      ended: false,
      cancelled: false,
      checkpoint: 1,
      early: o.early ? { grant: null, ...o.early } : null,
      lastcall: o.lastcall ? { released: false, bulletin: null, ...o.lastcall } : null,
      entries: {},
    };
  }
  return w;
}

export const clone = (w) => structuredClone(w);

// ---------------------------------------------------------------- helpers

function person(w, a) {
  if (!w.people[a]) w.people[a] = { consent_early: false, consent_late: false };
  return w.people[a];
}

function occStatus(o, now) {
  if (o.cancelled) return 'cancelled';
  if (o.ended || now >= o.end) return 'ended';
  if (o.started) return 'happening';
  if (now >= o.start) return 'awaiting_host';
  return 'upcoming';
}

function isOver(o, now) {
  const s = occStatus(o, now);
  return s === 'cancelled' || s === 'ended';
}

function admission(o, now) {
  if (isOver(o, now) || now >= o.request_until) return 'closed';
  if (!o.open) return 'paused';
  return 'open';
}

// R-04: occupied seats = whole approved and checked-in parties plus held and
// reconfirm parties whose deadline is still in the future. Pending, waitlisted
// and every terminal state count zero. Organizers are never counted.
let MUT = null; // set by apply/observe from params.MUTANT (self-test only)
function seatsOf(e, now) {
  if (ADMITTED.has(e.state)) return e.party;
  if ((e.state === 'held' || e.state === 'reconfirm') && (MUT === 'inclusive_deadline' ? e.deadline >= now : e.deadline > now)) return e.party;
  if (MUT === 'pending_holds_seats' && e.state === 'pending') return e.party;
  if (MUT === 'waitlist_holds_seats' && e.state === 'waitlisted') return e.party;
  return 0;
}

export function occupied(o, now) {
  let n = 0;
  for (const e of Object.values(o.entries)) n += seatsOf(e, now);
  return n;
}

const free = (o, now) => o.capacity - occupied(o, now);

// R-51: protected ordinary pending seats (pending requests at the current revision).
function pendingSeats(o) {
  let n = 0;
  for (const e of Object.values(o.entries)) if (e.state === 'pending' && e.checkpoint === o.checkpoint) n += e.party;
  return n;
}

function earlyRoom(w, o) {
  return Math.max(0, free(o, w.now) - pendingSeats(o) - w.params.EARLY_RESERVE);
}

// Lapsed holds and reconfirmation holds stop counting at their deadline (R-24,
// R-31). What the membership is called afterwards is not specified (AMB-04).
function sweep(w) {
  for (const o of Object.values(w.occ)) {
    for (const e of Object.values(o.entries)) {
      if ((e.state === 'held' || e.state === 'reconfirm') && (MUT === 'inclusive_deadline' ? e.deadline < w.now : e.deadline <= w.now)) {
        e.state = 'expired';
        e.deadline = null;
        e.amb = 'AMB-04';
      }
    }
  }
}

function hasCurrentMembership(w, actor, exceptOcc) {
  for (const o of Object.values(w.occ)) {
    if (o.id === exceptOcc) continue;
    const e = o.entries[actor];
    if (e && ADMITTED.has(e.state) && !isOver(o, w.now)) return true;
    if (e && (e.state === 'held' || e.state === 'reconfirm') && e.deadline > w.now && !isOver(o, w.now)) return true;
  }
  return false;
}

function nextAction(o, e, now) {
  if (isOver(o, now)) return 'none';
  if (!e) return admission(o, now) === 'open' ? 'request' : 'none';
  switch (e.state) {
    case 'pending':
      return e.checkpoint !== o.checkpoint ? 'reconfirm' : 'wait_host';
    case 'waitlisted':
      return e.checkpoint !== o.checkpoint ? 'reconfirm' : 'wait_host';
    case 'held':
      return e.checkpoint !== o.checkpoint ? 'reconfirm' : 'take_offer';
    case 'reconfirm':
      return 'reconfirm';
    case 'approved':
      return o.started && now < o.meet_until ? 'check_in' : 'none';
    case 'capacity_denied':
      return o.waitlist && admission(o, now) === 'open' ? 'join_waitlist' : 'none';
    default:
      return 'none';
  }
}

function message(e) {
  if (!e) return null;
  if (e.state === 'pending') return `Pending for ${e.party}. Awaiting host approval.`;
  if (e.state === 'approved') return `Approved for ${e.party}`;
  return null;
}

// The booking receipt a traveler sees for one occurrence (R-10).
function receiptView(w, o, actor) {
  const e = o.entries[actor];
  return {
    occurrence: o.id,
    occurrence_status: occStatus(o, w.now),
    membership_state: e ? e.state : 'none',
    actual_party: e ? e.party : null,
    plan_checkpoint: o.checkpoint,
    accepted_checkpoint: e ? e.checkpoint : null,
    deadline: e && (e.state === 'held' || e.state === 'reconfirm') ? e.deadline : null,
    next_action: nextAction(o, e, w.now),
    message_reference: message(e),
  };
}

const ok = (w, o, actor, extra = {}) => ({ outcome: 'ok', replayed: false, ...receiptView(w, o, actor), ...extra });
const existing = (w, o, actor) => ({ outcome: 'existing', replayed: false, ...receiptView(w, o, actor) });
const reject = (w, o, actor, reason, extra = {}) => ({
  outcome: 'rejected',
  reason,
  replayed: false,
  ...(o ? receiptView(w, o, actor) : {}),
  ...extra,
});
const hostOk = (o, extra = {}) => ({ outcome: 'ok', replayed: false, occurrence: o.id, plan_checkpoint: o.checkpoint, ...extra });
const hostReject = (o, reason, extra = {}) => ({ outcome: 'rejected', reason, replayed: false, occurrence: o?.id ?? null, ...extra });

const isHost = (o, a) => o.hosts.includes(a);

function fingerprint(cmd) {
  const { key, actor, at, note, ...rest } = cmd; // eslint-disable-line no-unused-vars
  return JSON.stringify(Object.keys(rest).sort().map((k) => [k, rest[k]]));
}

// ---------------------------------------------------------------- commands

const OPS = {
  // -- traveler: ordinary booking ------------------------------------------
  request(w, c) {
    const o = w.occ[c.occ];
    const a = c.actor;
    if (!Number.isInteger(c.party) || c.party < 1) return reject(w, o, a, 'invalid_party');
    if (o.cancelled) return reject(w, o, a, 'cancelled');
    if (isOver(o, w.now)) return reject(w, o, a, 'ended');
    if (isHost(o, a)) return reject(w, o, a, 'not_permitted');
    const cur = o.entries[a];
    // R-12: an existing current membership is returned; no second allocation,
    // and the stored party is not changed by a new request.
    if (cur && CURRENT.has(cur.state) && !mut(w, 'new_request_overwrites')) return existing(w, o, a);
    if (c.checkpoint !== o.checkpoint && !mut(w, 'no_stale_check')) return reject(w, o, a, 'stale_revision'); // R-13
    if (!o.open) return reject(w, o, a, 'paused'); // R-40
    if (w.now >= o.request_until) return reject(w, o, a, 'closed'); // R-02
    if (!o.late_admission && w.now >= o.start) return reject(w, o, a, 'closed', { amb: 'AMB-10' });
    if (c.party > free(o, w.now)) {
      // R-14: no whole-party fit. The unsuccessful capacity decision is kept
      // with the original party and occurrence. The party is never shrunk.
      o.entries[a] = { party: c.party, state: 'capacity_denied', checkpoint: o.checkpoint, deadline: null, filed: ++w.seq, via: c.via ?? 'ordinary' };
      const r = reject(w, o, a, 'no_whole_party_fit');
      if (o.waitlist) r.amb = 'AMB-02';
      if (o.waitlist) o.entries[a].amb = 'AMB-02';
      return r;
    }
    const again = cur && ['withdrawn', 'declined', 'expired'].includes(cur.state) ? 'AMB-06' : null;
    o.entries[a] = { party: c.party, state: 'pending', checkpoint: o.checkpoint, deadline: null, filed: ++w.seq, via: c.via ?? 'ordinary' };
    if (again) o.entries[a].amb = again;
    // R-54: a successful ordinary request supersedes an unallocated backup.
    if (!mut(w, 'supersede_never')) for (const t of w.tickets) if (t.owner === a && t.status === 'filed') t.status = 'superseded';
    return again ? ok(w, o, a, { amb: again }) : ok(w, o, a);
  },

  join_waitlist(w, c) {
    const o = w.occ[c.occ];
    const a = c.actor;
    if (!Number.isInteger(c.party) || c.party < 1) return reject(w, o, a, 'invalid_party');
    if (o.cancelled) return reject(w, o, a, 'cancelled');
    if (isOver(o, w.now)) return reject(w, o, a, 'ended');
    if (isHost(o, a)) return reject(w, o, a, 'not_permitted');
    const cur = o.entries[a];
    if (cur && CURRENT.has(cur.state)) return existing(w, o, a);
    if (!o.waitlist) return reject(w, o, a, 'waitlist_disabled'); // R-20
    if (c.checkpoint !== o.checkpoint) return reject(w, o, a, 'stale_revision');
    if (!o.open) return reject(w, o, a, 'paused');
    if (w.now >= o.request_until) return reject(w, o, a, 'closed');
    // R-21: a waitlist position consumes zero seats; order is filing order.
    const wasDenied = cur && cur.amb === 'AMB-02';
    o.entries[a] = { party: c.party, state: 'waitlisted', checkpoint: o.checkpoint, deadline: null, filed: ++w.seq, via: 'ordinary' };
    return wasDenied ? ok(w, o, a, { amb: 'AMB-02' }) : ok(w, o, a);
  },

  resize(w, c) {
    const o = w.occ[c.occ];
    const a = c.actor;
    const e = o.entries[a];
    if (isOver(o, w.now)) return reject(w, o, a, o.cancelled ? 'cancelled' : 'ended');
    if (!e || e.state !== 'pending') return reject(w, o, a, 'wrong_state'); // R-15
    if (c.checkpoint !== o.checkpoint || e.checkpoint !== o.checkpoint) return reject(w, o, a, 'stale_revision');
    if (c.confirmed !== true) return reject(w, o, a, 'needs_confirmation');
    if (c.expect !== e.party) return reject(w, o, a, 'party_mismatch'); // reply carries the stored size
    if (!Number.isInteger(c.party) || c.party < 1) return reject(w, o, a, 'invalid_party');
    const r0 = c.party > free(o, w.now) || c.party === e.party ? 'AMB-07' : null;
    e.party = c.party;
    const r = ok(w, o, a);
    if (r0) r.amb = r0;
    return r;
  },

  accept_move(w, c) {
    const o = w.occ[c.occ];
    const a = c.actor;
    const e = o.entries[a];
    if (isOver(o, w.now)) return reject(w, o, a, o.cancelled ? 'cancelled' : 'ended');
    if (!e) return reject(w, o, a, 'wrong_state');
    if (c.checkpoint !== o.checkpoint) return reject(w, o, a, 'stale_revision');
    if (c.confirmed !== true) return reject(w, o, a, 'needs_confirmation');
    if (e.state === 'expired') return reject(w, o, a, 'expired');
    if (e.state === 'reconfirm') {
      // R-32: an explicit acceptance of the reviewed revision restores approval.
      e.state = 'approved';
      e.deadline = null;
      e.checkpoint = o.checkpoint;
      return ok(w, o, a);
    }
    if (e.state === 'pending' || e.state === 'held' || e.state === 'waitlisted') {
      // R-33: a pending guest who accepts a move still needs host approval.
      if (e.checkpoint === o.checkpoint) return existing(w, o, a);
      e.checkpoint = o.checkpoint;
      return ok(w, o, a);
    }
    // R-34: no reconfirmation path exists for a checked-in guest.
    return reject(w, o, a, 'wrong_state');
  },

  take_offer(w, c) {
    const o = w.occ[c.occ];
    const a = c.actor;
    const e = o.entries[a];
    if (isOver(o, w.now)) return reject(w, o, a, o.cancelled ? 'cancelled' : 'ended');
    if (e && e.state === 'expired') return reject(w, o, a, 'expired'); // R-24 exclusive deadline
    if (!e || e.state !== 'held') return reject(w, o, a, 'wrong_state');
    if (e.checkpoint !== o.checkpoint) return reject(w, o, a, 'stale_revision');
    if (!o.open) return reject(w, o, a, 'paused'); // R-25 rechecks open policy
    e.state = 'approved';
    e.deadline = null;
    return ok(w, o, a);
  },

  check_in(w, c) {
    const o = w.occ[c.occ];
    const a = c.actor;
    const e = o.entries[a];
    if (isOver(o, w.now)) return reject(w, o, a, o.cancelled ? 'cancelled' : 'ended');
    if (!e) return reject(w, o, a, 'wrong_state');
    if (e.state === 'checked_in') return existing(w, o, a);
    if (e.state !== 'approved') return reject(w, o, a, 'wrong_state'); // R-36
    if (!o.started) return reject(w, o, a, 'not_started');
    if (w.now >= o.meet_until) return reject(w, o, a, 'checkin_closed'); // exclusive
    e.state = 'checked_in';
    return ok(w, o, a);
  },

  withdraw(w, c) {
    const o = w.occ[c.occ];
    const a = c.actor;
    const e = o.entries[a];
    if (!e || !CURRENT.has(e.state)) return reject(w, o, a, 'wrong_state');
    const amb = e.state === 'checked_in' ? 'AMB-13' : null;
    e.state = 'withdrawn'; // R-41 seats are released
    e.deadline = null;
    const r = ok(w, o, a);
    if (amb) r.amb = amb;
    return r;
  },

  detail(w, c) {
    return ok(w, w.occ[c.occ], c.actor); // read only (R-10)
  },

  link(w, c) {
    // R-70: saving the occurrence to an itinerary creates no membership.
    w.links[`${c.actor}|${c.occ}`] = true;
    return { outcome: 'ok', replayed: false, occurrence: c.occ };
  },

  set_consent(w, c) {
    person(w, c.actor)[c.kind === 'late' ? 'consent_late' : 'consent_early'] = !!c.value;
    return { outcome: 'ok', replayed: false };
  },

  // -- host ----------------------------------------------------------------
  approve(w, c) {
    const o = w.occ[c.occ];
    if (!isHost(o, c.actor)) return hostReject(o, 'not_permitted'); // R-16
    const e = o.entries[c.target];
    const view = () => ({ target: receiptView(w, o, c.target) });
    if (isOver(o, w.now)) return hostReject(o, o.cancelled ? 'cancelled' : 'ended', view());
    if (!e || e.state !== 'pending') return hostReject(o, 'wrong_state', view());
    if (e.checkpoint !== o.checkpoint && !mut(w, 'no_stale_check')) return hostReject(o, 'stale_revision', view()); // R-17
    if (!o.open) return hostReject(o, 'paused', view()); // R-40
    if (w.now >= o.decision_until) return hostReject(o, 'closed', view());
    if (e.party > free(o, w.now)) {
      if (mut(w, 'partial_admit') && free(o, w.now) > 0) {
        e.party = free(o, w.now);
        e.state = 'approved';
        return hostOk(o, view());
      }
      // R-18 whole party or nothing. The label kept by the losing request is AMB-03.
      e.amb = 'AMB-03';
      return hostReject(o, 'no_whole_party_fit', view());
    }
    e.state = 'approved';
    return hostOk(o, view());
  },

  decline(w, c) {
    const o = w.occ[c.occ];
    if (!isHost(o, c.actor)) return hostReject(o, 'not_permitted');
    const e = o.entries[c.target];
    if (!e || (e.state !== 'pending' && e.state !== 'waitlisted')) return hostReject(o, 'wrong_state');
    e.state = 'declined';
    return hostOk(o, { target: receiptView(w, o, c.target) });
  },

  offer(w, c) {
    const o = w.occ[c.occ];
    if (!isHost(o, c.actor)) return hostReject(o, 'not_permitted');
    const e = o.entries[c.target];
    const view = () => ({ target: receiptView(w, o, c.target) });
    if (isOver(o, w.now)) return hostReject(o, o.cancelled ? 'cancelled' : 'ended', view());
    if (!e || e.state !== 'waitlisted') return hostReject(o, 'wrong_state', view());
    if (e.party > free(o, w.now)) return hostReject(o, 'no_whole_party_fit', view()); // R-22
    const ttl = Math.min(c.ttl ?? w.params.HOLD_CAP, w.params.HOLD_CAP);
    const natural = w.now + ttl;
    const deadline = Math.min(natural, o.meet_until, o.end); // R-23
    e.state = 'held';
    e.deadline = deadline;
    const r = hostOk(o, view());
    if (deadline !== natural || !o.open || e.checkpoint !== o.checkpoint) r.amb = 'AMB-08';
    return r;
  },

  move_meeting(w, c) {
    const o = w.occ[c.occ];
    if (!isHost(o, c.actor)) return hostReject(o, 'not_permitted');
    if (isOver(o, w.now)) return hostReject(o, o.cancelled ? 'cancelled' : 'ended');
    o.checkpoint += 1; // R-30
    if (c.meet_until != null) o.meet_until = c.meet_until;
    for (const e of Object.values(o.entries)) {
      if (e.state === 'approved' || (mut(w, 'checked_in_reconfirm') && e.state === 'checked_in')) {
        e.state = 'reconfirm';
        e.deadline = Math.min(w.now + w.params.RECONFIRM_CAP, o.meet_until, o.end);
      } else if (e.state === 'held') {
        e.deadline = Math.min(e.deadline, o.meet_until);
      }
      // checked_in entries keep their state and their accepted checkpoint (R-34)
    }
    // R-55 / R-66: a moved meeting invalidates backup grants bound to the old revision.
    return hostOk(o);
  },

  pause(w, c) {
    const o = w.occ[c.occ];
    if (!isHost(o, c.actor)) return hostReject(o, 'not_permitted');
    o.open = false;
    return hostOk(o);
  },
  resume(w, c) {
    const o = w.occ[c.occ];
    if (!isHost(o, c.actor)) return hostReject(o, 'not_permitted');
    o.open = true;
    return hostOk(o);
  },
  start(w, c) {
    const o = w.occ[c.occ];
    if (!isHost(o, c.actor)) return hostReject(o, 'not_permitted');
    if (isOver(o, w.now)) return hostReject(o, o.cancelled ? 'cancelled' : 'ended');
    o.started = true;
    const r = hostOk(o);
    if (w.now < o.start) r.amb = 'AMB-12';
    return r;
  },
  end(w, c) {
    const o = w.occ[c.occ];
    if (!isHost(o, c.actor)) return hostReject(o, 'not_permitted');
    o.ended = true;
    return hostOk(o);
  },
  cancel(w, c) {
    const o = w.occ[c.occ];
    if (!isHost(o, c.actor)) return hostReject(o, 'not_permitted');
    o.cancelled = true;
    return hostOk(o);
  },
  set_waitlist(w, c) {
    const o = w.occ[c.occ];
    if (!isHost(o, c.actor)) return hostReject(o, 'not_permitted');
    o.waitlist = !!c.value; // R-20 existing positions and offers are kept
    return hostOk(o);
  },

  // -- early backup ----------------------------------------------------------
  grant_backup(w, c) {
    const o = w.occ[c.occ];
    if (!isHost(o, c.actor)) return hostReject(o, 'not_permitted');
    if (!o.early) return hostReject(o, 'wrong_state');
    o.early.grant = { host: c.actor, revision: o.checkpoint };
    return hostOk(o);
  },

  show_backup(w, c) {
    const a = c.actor;
    const chk = backupEligibility(w, a, c.source);
    if (c.opened !== true) return { outcome: 'rejected', reason: 'explicit_action_required', replayed: false, options: [] };
    if (chk.reason) return { outcome: 'rejected', reason: chk.reason, replayed: false, options: [] };
    const options = backupCandidates(w, a, c.source).map((o) => ({
      target: o.id,
      party: chk.party,
      revision: o.checkpoint,
      venue: o.venue,
      start: o.start,
    }));
    return { outcome: 'ok', replayed: false, options };
  },

  file_backup(w, c) {
    const a = c.actor;
    const pending = (t) => ({
      outcome: 'ok',
      replayed: false,
      backup_state: t.status,
      target: t.target,
      actual_party: t.party,
      revision: t.revision,
      message_reference: t.status === 'filed' ? 'Backup application pending' : null,
    });
    const prior = w.tickets.find((t) => t.owner === a && t.source === c.source);
    if (prior) return { ...pending(prior), outcome: 'existing' }; // R-53 one ticket per denial
    if (c.tapped !== true) return { outcome: 'rejected', reason: 'explicit_action_required', replayed: false };
    const chk = backupEligibility(w, a, c.source);
    if (chk.reason) return { outcome: 'rejected', reason: chk.reason, replayed: false };
    const o = w.occ[c.target];
    if (c.revision !== o.checkpoint) return { outcome: 'rejected', reason: 'stale_revision', replayed: false };
    if (!backupCandidates(w, a, c.source).some((x) => x.id === c.target)) {
      return { outcome: 'rejected', reason: 'unavailable', replayed: false };
    }
    if (w.tickets.some((t) => t.owner === a && t.status === 'filed')) {
      return { outcome: 'rejected', reason: 'already_filed', replayed: false };
    }
    const t = { owner: a, source: c.source, target: c.target, party: chk.party, revision: o.checkpoint, filed: ++w.seq, status: 'filed' };
    w.tickets.push(t); // R-52 a filed backup reserves zero seats
    return pending(t);
  },

  release_backup(w, c) {
    const o = w.occ[c.occ];
    if (!isHost(o, c.actor)) return hostReject(o, 'not_permitted');
    if (!o.early) return hostReject(o, 'wrong_state');
    const rk = `${o.id}|${o.checkpoint}`;
    if (w.releases[rk]) return { ...hostOk(o, { results: w.releases[rk] }), outcome: 'existing' }; // R-57
    if (w.now < o.early.release_at) return hostReject(o, 'too_early');
    if (isOver(o, w.now)) return hostReject(o, o.cancelled ? 'cancelled' : 'ended');
    const results = {};
    const filed = w.tickets.filter((t) => t.target === o.id && t.status === 'filed').sort((x, y) => x.filed - y.filed);
    for (const t of filed) {
      // R-56: filing order, named host acceptance, current whole-party fit,
      // and a recheck of consent, grant, revision and other commitments.
      const named = (c.accept ?? []).includes(t.owner);
      const grantOk = o.early.grant && o.early.grant.revision === o.checkpoint && isHost(o, o.early.grant.host);
      const fits = earlyRoom(w, o) >= t.party;
      const good =
        named && grantOk && fits && o.open && t.revision === o.checkpoint && person(w, t.owner).consent_early && !hasCurrentMembership(w, t.owner, null) && !(o.entries[t.owner] && CURRENT.has(o.entries[t.owner].state));
      if (good) {
        o.entries[t.owner] = { party: t.party, state: 'approved', checkpoint: o.checkpoint, deadline: null, filed: ++w.seq, via: 'early' };
        t.status = 'approved';
        results[t.owner] = 'approved';
      } else {
        t.status = 'not_approved'; // label is AMB-15; zero seats is scored
        results[t.owner] = 'not_approved';
      }
    }
    w.releases[rk] = results;
    return hostOk(o, { results });
  },

  // -- last call ---------------------------------------------------------------
  lastcall_release(w, c) {
    const o = w.occ[c.occ];
    if (!isHost(o, c.actor)) return hostReject(o, 'not_permitted');
    if (!o.lastcall) return hostReject(o, 'wrong_state');
    o.lastcall.released = c.value ?? true;
    return hostOk(o);
  },

  set_entry_minimum(w, c) {
    // An authenticated, route-independent entry bulletin for the public venue (R-64).
    const o = w.occ[c.occ];
    o.lastcall.bulletin = { minimum: c.minimum, all_entry_routes: c.all_entry_routes !== false };
    return { outcome: 'ok', replayed: false };
  },

  lastcall_issue(w, c) {
    // System step: issue named offers for one released occurrence (R-60..R-65).
    const o = w.occ[c.occ];
    const issued = [];
    const suppressed = {};
    for (const a of Object.keys(w.people).sort()) {
      const src = lastcallDenial(w, a, o);
      if (!src) continue;
      if (w.offers.some((f) => f.owner === a && f.source === src.id)) continue; // once per original denial
      const why = lastcallIneligible(w, a, o, src.entries[a].party);
      if (why) {
        suppressed[a] = why;
        continue;
      }
      const f = {
        owner: a,
        source: src.id,
        target: o.id,
        party: src.entries[a].party,
        revision: o.checkpoint,
        sent: w.now,
        expires: Math.min(w.now + w.params.LASTCALL_OFFER_TTL, o.lastcall.offer_cap),
        job: 'queued',
        withdrawn: false,
      };
      w.offers.push(f); // R-61 nonexclusive, zero seats
      issued.push(a);
    }
    return { outcome: 'ok', replayed: false, issued, suppressed };
  },

  lastcall_dispatch(w, c) {
    // Delivery worker for one owner's offer job (R-67).
    const f = w.offers.find((x) => x.owner === c.owner && x.target === c.occ);
    if (!f) return { outcome: 'rejected', reason: 'unavailable', replayed: false };
    const tok = `${f.owner}|${f.source}|${f.target}`;
    if (w.provider[tok] && mut(w, 'double_send')) {
      w.provider[tok] += 1;
      return { outcome: 'ok', replayed: false, job: f.job, provider_acceptances: w.provider[tok] };
    }
    if (w.provider[tok]) {
      f.job = 'accepted'; // reconcile the original provider key; never a second send
      return { outcome: 'ok', replayed: true, job: f.job, provider_acceptances: w.provider[tok] };
    }
    if (f.job === 'suppressed') return { outcome: 'ok', replayed: true, job: f.job, provider_acceptances: 0 };
    const o = w.occ[f.target];
    const why = offerInvalid(w, f) ?? (w.now > o.lastcall.send_until ? 'window_missed' : null) ?? lastcallIneligible(w, f.owner, o, f.party, true);
    if (why) {
      f.job = 'suppressed';
      return { outcome: 'ok', replayed: false, job: f.job, suppressed_because: why, provider_acceptances: 0 };
    }
    w.provider[tok] = 1;
    f.job = 'accepted';
    return { outcome: 'ok', replayed: false, job: f.job, provider_acceptances: 1 };
  },

  offer_open(w, c) {
    const f = w.offers.find((x) => x.owner === c.owner && x.target === c.occ);
    // R-68: a private named offer is owner-bound; anyone else sees a neutral unavailable state.
    if (!f || c.actor !== f.owner) return { outcome: 'rejected', reason: 'unavailable', replayed: false };
    const why = offerInvalid(w, f);
    return {
      outcome: 'ok',
      replayed: false,
      offer_state: why ?? 'valid',
      actionable: !why,
      target: f.target,
      party: f.party,
      revision: f.revision,
      expires: f.expires,
    };
  },

  offer_request(w, c) {
    const f = w.offers.find((x) => x.owner === c.owner && x.target === c.occ);
    if (!f || c.actor !== f.owner) return { outcome: 'rejected', reason: 'unavailable', replayed: false };
    const o = w.occ[f.target];
    const cur = o.entries[c.actor];
    if (cur && CURRENT.has(cur.state)) return existing(w, o, c.actor);
    const why = offerInvalid(w, f);
    if (why) return reject(w, o, c.actor, why === 'expired' ? 'expired' : 'offer_invalid', { offer_state: why });
    // R-69: a fresh tap files an ordinary pending request for the bound party
    // and revision; the host still decides.
    return OPS.request(w, { actor: c.actor, occ: f.target, party: f.party, checkpoint: f.revision, via: 'last_call' });
  },
};

// ---------------------------------------------------------------- early backup rules

function backupEligibility(w, actor, sourceId) {
  const src = w.occ[sourceId];
  const e = src?.entries[actor];
  // R-50: only a recorded whole-party capacity denial on an outing that has
  // ended qualifies. A waitlist position, a host decline or a full card do not.
  if (!e || e.state !== 'capacity_denied') return { reason: 'no_recorded_denial' };
  if (occStatus(src, w.now) !== 'ended') return { reason: 'source_not_ended' };
  if (!person(w, actor).consent_early) return { reason: 'consent_required' };
  return { party: e.party };
}

function backupCandidates(w, actor, sourceId) {
  const src = w.occ[sourceId];
  const party = src.entries[actor].party;
  const load = (o) => w.tickets.filter((t) => t.target === o.id && t.status === 'filed').reduce((n, t) => n + t.party, 0);
  return Object.values(w.occ)
    .filter((o) => {
      if (o.id === sourceId || !o.early) return false;
      if (o.city !== src.city || o.venue !== src.venue || !o.public) return false; // same published venue
      if (isOver(o, w.now) || !o.open) return false;
      const g = o.early.grant;
      if (!g || g.revision !== o.checkpoint || !isHost(o, g.host)) return false; // current host grant
      if (w.now < o.early.file_from || w.now >= o.early.file_until) return false; // filing window
      const mine = o.entries[actor];
      if (mine && CURRENT.has(mine.state)) return false;
      return earlyRoom(w, o) >= party; // R-51 whole party only
    })
    .sort((x, y) => {
      const tx = x.tag === src.tag ? 1 : 0;
      const ty = y.tag === src.tag ? 1 : 0;
      if (tx !== ty) return ty - tx;
      const hx = earlyRoom(w, x) - load(x);
      const hy = earlyRoom(w, y) - load(y);
      if (hx !== hy) return hy - hx;
      return x.id < y.id ? -1 : 1;
    });
}

// ---------------------------------------------------------------- last-call rules

function lastcallDenial(w, actor, target) {
  for (const o of Object.values(w.occ)) {
    if (o.id === target.id || o.city !== target.city) continue;
    const e = o.entries[actor];
    if (e && e.state === 'capacity_denied' && occStatus(o, w.now) === 'ended') return o;
  }
  return null;
}

function entryMinimum(w, o) {
  const b = o.lastcall.bulletin;
  const base = o.lastcall.entry_min ?? w.params.LASTCALL_BASE_ENTRY_MIN;
  // A stricter minimum binds only when it covers every entry route (R-64).
  return b && b.all_entry_routes ? Math.max(base, b.minimum) : base;
}

function lastcallIneligible(w, actor, o, party, resend = false) {
  const lc = o.lastcall;
  if (!lc || !lc.released) return 'not_released';
  if (!person(w, actor).consent_late) return 'consent_required';
  if (!o.public || isOver(o, w.now) || !o.open) return 'unavailable';
  if (!resend && (w.now < lc.send_from || w.now > lc.send_until)) return 'outside_send_window';
  if (hasCurrentMembership(w, actor, null)) return 'existing_commitment';
  const room = free(o, w.now) - pendingSeats(o) - w.params.LASTCALL_WALKUP_BUFFER;
  if (room < party) return 'no_whole_party_fit';
  const earliest = Math.max(w.now + lc.host_delay, lc.priority_end);
  if (!(earliest + entryMinimum(w, o) < lc.checkin_close)) return 'unreachable'; // exclusive close
  return null;
}

function offerInvalid(w, f) {
  const o = w.occ[f.target];
  if (f.withdrawn || !o.lastcall.released) return 'withdrawn';
  if (w.now >= f.expires) return 'expired'; // exclusive expiry
  if (o.checkpoint !== f.revision) return 'moved';
  if (isOver(o, w.now) || !o.open || !o.public) return 'withdrawn';
  if (!person(w, f.owner).consent_late) return 'withdrawn';
  if (free(o, w.now) < f.party) return 'filled';
  return null;
}

// ---------------------------------------------------------------- driver

const KEYED = new Set([
  'request', 'join_waitlist', 'resize', 'accept_move', 'take_offer', 'check_in', 'withdraw',
  'approve', 'decline', 'offer', 'move_meeting', 'file_backup', 'release_backup', 'offer_request',
]);

export function advance(w, to) {
  MUT = w.params.MUTANT ?? null;
  if (to < w.now) throw new Error(`clock cannot go back: ${w.now} -> ${to}`);
  w.now = to;
  sweep(w);
}

// Apply one command at the current clock. Returns the expected reply.
export function apply(w, cmd) {
  MUT = w.params.MUTANT ?? null;
  sweep(w);
  const fn = OPS[cmd.op];
  if (!fn) throw new Error(`unknown op ${cmd.op}`);
  if (cmd.key != null && KEYED.has(cmd.op) && !mut(w, 'no_idempotency')) {
    const rk = `${cmd.actor}|${cmd.key}`;
    const fp = fingerprint(cmd);
    const prior = w.receipts[rk];
    if (prior) {
      // R-11: one receipt per actor and intent. Different inputs under the
      // same intent never apply; the same inputs return the current receipt.
      if (prior.fp !== fp) return { outcome: 'rejected', reason: 'key_conflict', replayed: false };
      const view = cmd.occ && w.occ[cmd.occ] && cmd.op !== 'approve' && cmd.op !== 'decline' && cmd.op !== 'offer' && cmd.op !== 'move_meeting' && cmd.op !== 'release_backup'
        ? receiptView(w, w.occ[cmd.occ], cmd.actor)
        : { occurrence: cmd.occ ?? null };
      const r = { outcome: 'replayed', replayed: true, stored_outcome: prior.outcome, ...view };
      if (cmd.target && w.occ[cmd.occ]) r.target = receiptView(w, w.occ[cmd.occ], cmd.target);
      if (cmd.op === 'release_backup') r.results = w.releases[`${cmd.occ}|${w.occ[cmd.occ].checkpoint}`] ?? null;
      if (cmd.op === 'file_backup') {
        const t = w.tickets.find((x) => x.owner === cmd.actor && x.source === cmd.source);
        if (t) Object.assign(r, { backup_state: t.status, target: t.target, actual_party: t.party });
      }
      if (prior.outcome === 'rejected') r.amb = 'AMB-19';
      return r;
    }
    const reply = fn(w, cmd);
    w.receipts[rk] = { fp, outcome: reply.outcome };
    return reply;
  }
  return fn(w, cmd);
}

// Everything an evaluator compares after a step (see ../ADAPTER-CONTRACT.md).
export function observe(w) {
  MUT = w.params.MUTANT ?? null;
  const now = w.now;
  const out = { now, occurrences: {}, parties: {}, calendar: {}, backups: [], offers: [], unscored: [] };
  for (const o of Object.values(w.occ)) {
    const es = Object.entries(o.entries);
    const byFiled = (s) => es.filter(([, e]) => e.state === s).sort((x, y) => x[1].filed - y[1].filed).map(([a]) => a);
    out.occurrences[o.id] = {
      status: occStatus(o, now),
      admission: admission(o, now),
      checkpoint: o.checkpoint,
      capacity: o.capacity,
      occupied: occupied(o, now),
      free: free(o, now),
      pending_seats: pendingSeats(o),
      pending_queue: byFiled('pending'),
      waitlist: MUT === 'waitlist_lifo' ? byFiled('waitlisted').reverse() : byFiled('waitlisted'),
      waitlist_enabled: o.waitlist,
    };
    out.parties[o.id] = {};
    for (const [a, e] of es) {
      const eff = (e.state === 'held' || e.state === 'reconfirm') && (MUT === 'inclusive_deadline' ? e.deadline < now : e.deadline <= now) ? 'expired' : e.state;
      out.parties[o.id][a] = {
        owner: a,
        party: e.party,
        state: eff,
        seats: seatsOf(e, now),
        accepted_checkpoint: e.checkpoint,
        deadline: eff === 'held' || eff === 'reconfirm' ? e.deadline : null,
        next_action: nextAction(o, { ...e, state: eff }, now),
        via: e.via,
      };
      const amb = eff === 'expired' ? 'AMB-04' : e.amb;
      if (amb && (eff === 'expired' || eff === 'pending' || eff === 'capacity_denied')) {
        out.unscored.push({ path: `parties.${o.id}.${a}.state`, amb });
        out.unscored.push({ path: `parties.${o.id}.${a}.next_action`, amb });
        out.unscored.push({ path: `occurrences.${o.id}.pending_queue`, amb, tainted: a });
        out.unscored.push({ path: `occurrences.${o.id}.waitlist`, amb, tainted: a });
        out.unscored.push({ path: `occurrences.${o.id}.pending_seats`, amb, tainted: a });
      }
      if (isOver(o, now) && !ADMITTED.has(eff)) out.unscored.push({ path: `parties.${o.id}.${a}.state`, amb: 'AMB-17' });
      else if (eff === 'pending' && now >= o.decision_until) {
        out.unscored.push({ path: `parties.${o.id}.${a}.state`, amb: 'AMB-20' });
        out.unscored.push({ path: `parties.${o.id}.${a}.next_action`, amb: 'AMB-20' });
        out.unscored.push({ path: `occurrences.${o.id}.pending_queue`, amb: 'AMB-20', tainted: a });
        out.unscored.push({ path: `occurrences.${o.id}.pending_seats`, amb: 'AMB-20', tainted: a });
      }
    }
  }
  // Calendar projection (R-70..R-73): a confirmed block needs an actual
  // approved or checked-in membership on an active, unfinished occurrence.
  const pairs = new Set(Object.keys(w.links));
  for (const o of Object.values(w.occ)) for (const a of Object.keys(o.entries)) pairs.add(`${a}|${o.id}`);
  for (const p of [...pairs].sort()) {
    const [a, oid] = p.split('|');
    const o = w.occ[oid];
    const e = o.entries[a];
    const eff = e ? ((e.state === 'held' || e.state === 'reconfirm') && (MUT === 'inclusive_deadline' ? e.deadline < now : e.deadline <= now) ? 'expired' : e.state) : 'none';
    const confirmed = !!e && (ADMITTED.has(eff) || (MUT === 'calendar_confirms_pending' && eff === 'pending')) && !isOver(o, now);
    const linked = !!w.links[p];
    (out.calendar[a] ??= {})[oid] = {
      linked,
      confirmed,
      occurrence_status: occStatus(o, now),
      needs_reconfirm: eff === 'reconfirm' || (!!e && CURRENT.has(eff) && eff !== 'checked_in' && e.checkpoint !== o.checkpoint),
      shown_checkpoint: o.checkpoint,
      accepted_checkpoint: e ? e.checkpoint : null,
      party: e && CURRENT.has(eff) ? e.party : null,
    };
    if (!linked) {
      out.unscored.push({ path: `calendar.${a}.${oid}.linked`, amb: 'AMB-11' });
      if (confirmed) out.unscored.push({ path: `calendar.${a}.${oid}`, amb: 'AMB-11' });
    }
  }
  for (const t of [...w.tickets].sort((x, y) => x.filed - y.filed)) {
    out.backups.push({ owner: t.owner, source: t.source, target: t.target, party: t.party, revision: t.revision, status: t.status, seats: 0 });
    if (t.status === 'not_approved') out.unscored.push({ path: `backups[owner=${t.owner}].status`, amb: 'AMB-15' });
  }
  for (const f of w.offers) {
    const tok = `${f.owner}|${f.source}|${f.target}`;
    out.offers.push({
      owner: f.owner,
      source: f.source,
      target: f.target,
      party: f.party,
      revision: f.revision,
      sent: f.sent,
      expires: f.expires,
      state: offerInvalid(w, f) ?? 'valid',
      seats: 0,
      job: f.job,
      provider_acceptances: w.provider[tok] ?? 0,
    });
  }
  return out;
}

// True when a party's later behaviour depends on an ambiguous requirement.
export function isTainted(w, occId, actor) {
  const e = w.occ[occId]?.entries[actor];
  return !!e && (!!e.amb || e.state === 'expired');
}
