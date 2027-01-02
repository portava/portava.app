// Seeded command generation for one ordinary outing (fast-check).
//
// A "raw" value is a model-independent choice (which kind of action, which
// actor, which size). `concretize` turns it into a concrete command for the
// current model state, or null when the action would not be meaningful or
// would step into an ambiguous requirement (see ../AMBIGUITIES.md). Parties
// whose later behaviour depends on an ambiguity are left alone from then on.

import * as fc from 'fast-check';
import { clone, apply, advance, isTainted } from '../model/roam-model.mjs';

export const OCC = 'O1';
export const ACTORS = ['A', 'B', 'C', 'D', 'E', 'F'];

export const fixtureFor = (cfg) => ({
  occurrences: [{
    id: OCC, city: 'city-1', venue: 'venue-1', tag: 'walk', hosts: ['host', 'cohost'],
    capacity: cfg.capacity, start: 1000, end: 1200, request_until: 900, decision_until: 950, meet_until: 1100,
    waitlist: cfg.waitlist, late_admission: true,
  }],
});

export const configArb = fc.record({ capacity: fc.integer({ min: 2, max: 4 }), waitlist: fc.oneof({ weight: 3, arbitrary: fc.constant(true) }, { weight: 1, arbitrary: fc.constant(false) }) });

const w = (weight, kind) => ({ weight, arbitrary: fc.constant(kind) });
export const rawArb = fc.record({
  kind: fc.oneof(
    w(5, 'request'), w(5, 'join_waitlist'), w(9, 'approve'), w(1, 'decline'), w(6, 'offer'), w(8, 'take'),
    w(4, 'withdraw'), w(2, 'resize'), w(2, 'move'), w(4, 'accept'), w(1, 'pause'), w(2, 'resume'),
    w(3, 'replay'), w(2, 'tick'), w(1, 'detail'), w(1, 'link'),
  ),
  actor: fc.integer({ min: 0, max: ACTORS.length - 1 }),
  party: fc.integer({ min: 1, max: 3 }),
  pick: fc.integer({ min: 0, max: 5 }),
  ttl: fc.integer({ min: 1, max: 6 }),
  dt: fc.integer({ min: 1, max: 4 }),
  twist: fc.integer({ min: 0, max: 9 }), // 0 selects the "wrong input" variant of a command
  byCohost: fc.boolean(),
});

const CURRENT = ['pending', 'waitlisted', 'held', 'approved', 'reconfirm', 'checked_in'];

// m = { world, n (intent counter), accepted (keyed commands that were accepted) }
export function concretize(m, raw) {
  const world = m.world;
  const o = world.occ[OCC];
  const a = ACTORS[raw.actor];
  const e = o.entries[a];
  const host = raw.byCohost ? 'cohost' : 'host';
  const key = () => `k${m.n + 1}`;
  const occupied = Object.values(o.entries).reduce((n, x) => n + (['approved', 'checked_in'].includes(x.state) || ((x.state === 'held' || x.state === 'reconfirm') && x.deadline > world.now) ? x.party : 0), 0);
  const free = o.capacity - occupied;
  const clean = (actor) => !isTainted(world, OCC, actor);
  const pick = (xs) => (xs.length ? xs[raw.pick % xs.length] : null);
  const inState = (s) => Object.entries(o.entries).filter(([x, v]) => v.state === s && clean(x)).sort((x, y) => x[1].filed - y[1].filed).map(([x]) => x);

  switch (raw.kind) {
    case 'tick':
      return { op: 'tick', dt: raw.dt };
    case 'detail':
      return clean(a) && raw.twist < 4 ? { op: 'detail', actor: a, occ: OCC } : null;
    case 'link':
      return raw.twist < 4 && !world.links[`${a}|${OCC}`] ? { op: 'link', actor: a, occ: OCC } : null;
    case 'pause':
      return o.open && raw.twist < 5 ? { op: 'pause', actor: host, occ: OCC } : null;
    case 'resume':
      return o.open ? null : { op: 'resume', actor: host, occ: OCC };
    case 'request': {
      if (e && (!clean(a) || ['withdrawn', 'declined', 'expired'].includes(e.state))) return null; // AMB-06
      if (o.waitlist && raw.party > free && !(e && CURRENT.includes(e.state))) return null; // AMB-02
      const stale = raw.twist === 0 && o.checkpoint > 1 && !(e && CURRENT.includes(e.state));
      return { op: 'request', actor: a, occ: OCC, party: raw.party, checkpoint: stale ? o.checkpoint - 1 : o.checkpoint, key: key() };
    }
    case 'join_waitlist': {
      if (e && (!clean(a) || ['withdrawn', 'declined', 'expired'].includes(e.state))) return null;
      if (e && e.state === 'capacity_denied' && e.amb) return null;
      if (!o.waitlist && raw.twist !== 0) return null; // the disabled-waitlist refusal is exercised occasionally
      if (o.waitlist && raw.party <= free && !(e && CURRENT.includes(e.state))) return null; // a party that fits has no reason to wait
      return { op: 'join_waitlist', actor: a, occ: OCC, party: raw.party, checkpoint: o.checkpoint, key: key() };
    }
    case 'approve': {
      const t = raw.twist === 0 ? pick(Object.keys(o.entries).filter(clean)) : pick(inState('pending'));
      return t ? { op: 'approve', actor: raw.twist === 1 ? t : host, occ: OCC, target: t, key: key() } : null;
    }
    case 'decline': {
      const t = pick(inState('pending'));
      return t ? { op: 'decline', actor: host, occ: OCC, target: t, key: key() } : null;
    }
    case 'offer': {
      const t = inState('waitlisted')[0]; // always the first in filing order (AMB-08)
      if (!t || !o.open || o.entries[t].checkpoint !== o.checkpoint) return null;
      const all = Object.entries(o.entries).filter(([, v]) => v.state === 'waitlisted').sort((x, y) => x[1].filed - y[1].filed);
      if (all[0][0] !== t) return null;
      if (o.entries[t].party > free && raw.twist !== 0) return null; // mostly offer when the party fits
      return { op: 'offer', actor: host, occ: OCC, target: t, key: key() };
    }
    case 'take': {
      const t = pick(inState('held'));
      return t ? { op: 'take_offer', actor: t, occ: OCC, key: key() } : null;
    }
    case 'withdraw': {
      const live = Object.keys(o.entries).filter((x) => clean(x) && CURRENT.includes(o.entries[x].state) && o.entries[x].state !== 'checked_in');
      const seated = live.filter((x) => o.entries[x].state === 'approved');
      const t = pick(raw.twist < 6 && seated.length ? seated : live);
      return t ? { op: 'withdraw', actor: t, occ: OCC, key: key() } : null;
    }
    case 'resize': {
      const t = pick(inState('pending').filter((x) => o.entries[x].checkpoint === o.checkpoint));
      if (!t) return null;
      const old = o.entries[t].party;
      if (raw.party === old || raw.party > free) return null; // AMB-07
      return { op: 'resize', actor: t, occ: OCC, party: raw.party, expect: raw.twist === 0 ? old + 1 : old, checkpoint: o.checkpoint, confirmed: raw.twist !== 1, key: key() };
    }
    case 'move':
      return raw.twist < 3 && o.checkpoint < 4 ? { op: 'move_meeting', actor: host, occ: OCC, key: key() } : null;
    case 'accept': {
      const t = pick(Object.keys(o.entries).filter((x) => clean(x) && (o.entries[x].state === 'reconfirm' || (['pending', 'held', 'waitlisted'].includes(o.entries[x].state) && o.entries[x].checkpoint !== o.checkpoint))));
      return t ? { op: 'accept_move', actor: t, occ: OCC, checkpoint: o.checkpoint, confirmed: true, key: key() } : null;
    }
    case 'replay': {
      const c = pick(m.accepted.filter((x) => clean(x.actor) && (!x.target || clean(x.target))));
      return c ?? null;
    }
    default:
      return null;
  }
}

// Apply a concrete command to the model side. Returns the expected reply (null for a tick).
export function step(m, cmd) {
  if (cmd.op === 'tick') {
    advance(m.world, m.world.now + cmd.dt);
    return null;
  }
  const fresh = cmd.key === `k${m.n + 1}`;
  const reply = apply(m.world, cmd);
  if (fresh) {
    m.n += 1;
    if (reply.outcome === 'ok') m.accepted.push(cmd);
  }
  return reply;
}

// A command is kept only if it does not rely on an ambiguous requirement,
// except for the two that cannot be avoided in a sold-out story: a refused
// approval (AMB-03) and a lapsed hold (AMB-04). Those parties are then left alone.
export function admissible(m, cmd) {
  if (cmd.op === 'tick') return true;
  const probe = { world: clone(m.world), n: m.n, accepted: [...m.accepted] };
  const reply = step(probe, cmd);
  return !reply.amb || reply.amb === 'AMB-03';
}
