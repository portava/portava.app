// Normalize only product data. No requests, commands or expected histories here.
import { Unsupported } from './admission.mjs';

export const unavailable = '__unobservable__';
const epoch = Date.UTC(2035, 0, 1);
export const iso = tick => new Date(epoch + tick * 60_000).toISOString();
export function tick(instant) {
  const at = Date.parse(instant);
  if (!Number.isFinite(at)) throw new Unsupported('Invalid product timestamp');
  return (at - epoch) / 60_000;
}

function status(row, now) {
  if (!row.active) return 'ended';
  if (row.started) return 'happening';
  return now >= tick(row.startsAt) ? 'awaiting_host' : 'upcoming';
}

export function hostView(row, names, now) {
  if (!row?.host || !Array.isArray(row.queue)) throw new Unsupported('Host queue unavailable');
  const pending = row.queue.filter(p => p.state === 'pending');
  const waiting = row.queue.filter(p => p.state === 'waitlisted');
  const actor = p => {
    if (!Object.hasOwn(names, p.bookerId)) throw new Unsupported('Unknown booker in host queue');
    return names[p.bookerId];
  };
  // Preserve the wire order, even when it differs from filing order.
  return {
    status: status(row, now),
    admission: !row.active ? 'closed' : !row.open ? 'paused' : row.canRequest ? 'open' : 'closed',
    checkpoint: row.checkpoint, capacity: row.capacity,
    // Inactive outings force remaining to zero regardless of seat use in 4234.
    occupied: row.active ? row.capacity - row.remaining : unavailable,
    free: row.remaining,
    pending_seats: pending.reduce((total, p) => total + p.party, 0),
    pending_queue: pending.map(actor), waitlist: waiting.map(actor),
    waitlist_enabled: row.waitlistEnabled,
  };
}

export function detailReply(row, now) {
  if (!row || !Object.hasOwn(row, 'mine')) throw new Unsupported('Missing traveler detail');
  const p = row.mine;
  return {
    outcome: 'ok', occurrence_status: status(row, now),
    membership_state: p?.state ?? 'none', actual_party: p?.party ?? null,
    plan_checkpoint: row.checkpoint, accepted_checkpoint: p?.checkpoint ?? null,
    // Pending and waitlist deadlines are decision cutoffs, not hold deadlines.
    deadline: ['held','reconfirm'].includes(p?.state) ? tick(p.deadline) : null,
    next_action: row.nextAction ?? unavailable,
  };
}

export function travelerView(row, owner, now) {
  const r = detailReply(row, now);
  if (row.mine === null) return null;
  // Same categories as roam_seats_used. An ended view masks the original state.
  const seats = ['approved','checked_in','held','reconfirm'].includes(r.membership_state)
    ? r.actual_party : ['pending','waitlisted','expired','withdrawn','closed'].includes(r.membership_state)
      ? 0 : unavailable;
  return { owner, party:r.actual_party, state:r.membership_state, seats,
    accepted_checkpoint:r.accepted_checkpoint, deadline:r.deadline, next_action:r.next_action };
}
