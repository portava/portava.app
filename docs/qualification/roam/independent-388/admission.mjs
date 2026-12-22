// Transport translation only. Never import expectations or the reference model.
import { createHash } from 'node:crypto';

export class Unsupported extends Error {}

// Symbolic keys in the package stand for UUIDs on the wire. Never incorporate
// the action, party, target, time or actor. Reuse across terms must stay reuse.
export function wireKey(key) {
  if (typeof key !== 'string' || !key) throw new Unsupported('Missing intent key');
  if (/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(key)) return key;
  const h = createHash('sha256').update('roam-388/intent/' + key).digest('hex');
  return [h.slice(0,8), h.slice(8,12), '4'+h.slice(13,16), 'a'+h.slice(17,20), h.slice(20,32)].join('-');
}

const actions = new Map(Object.entries({
  request:'request', join_waitlist:'waitlist', approve:'approve', offer:'offer',
  resize:'resize', take_offer:'take_offer', check_in:'checkin', withdraw:'withdraw',
  accept_move:'accept_move', move_meeting:'move', pause:'pause', resume:'open',
  start:'start', end:'end', set_waitlist:'set_waitlist',
}));

// Input-only limits. Availability of a reviewed card, visible request or
// delivery job can only be checked later, against the actual product.
export function commandGap(cmd) {
  if (cmd.op==='decline' || cmd.op==='cancel') return 'No admission mapping for '+cmd.op;
  if (['accept_move','resize'].includes(cmd.op) && cmd.confirmed!==true)
    return 'Confirmation is not represented by the action schema';
  if (cmd.op==='show_backup' && cmd.opened!==true) return 'No open flag on assistance endpoint';
  if (cmd.op==='file_backup' && cmd.tapped!==true) return 'No tap flag on filing endpoint';
}

// ctx is a snapshot captured before submission. The caller must retain the
// original bound identifiers for retries, including retries after a crash.
export function admission(cmd, ctx) {
  const path = '/roam/outings/' + ctx.outing;
  if (cmd.op === 'detail') return { method:'GET', path };
  const action = actions.get(cmd.op);
  if (!action) throw new Unsupported('No admission mapping for ' + cmd.op);
  const gap=commandGap(cmd);
  if (gap) throw new Unsupported(gap);
  const key = wireKey(cmd.key === undefined ? ctx.stepKey : cmd.key);
  const checkpoint = cmd.checkpoint ?? ctx.checkpoint;
  if (!Number.isSafeInteger(checkpoint)) throw new Unsupported('No observed meeting revision');
  const body = { action, key, checkpoint };
  if (['request','waitlist','resize'].includes(action)) body.party = cmd.party;
  if (['request','waitlist'].includes(action)) {
    if (!ctx.card) throw new Unsupported('No reviewed public card');
    body.card = ctx.card;
  }
  if (['approve','offer','take_offer','resize','accept_move','withdraw','checkin'].includes(action)) {
    if (!ctx.requestId) throw new Unsupported('No observed request identifier');
    body.requestId = ctx.requestId;
  }
  if (['approve','offer','take_offer'].includes(action)) {
    if (!Number.isSafeInteger(ctx.party)) throw new Unsupported('No observed party size');
    body.party = ctx.party;
    if (action !== 'take_offer') {
      if (!ctx.bookerId) throw new Unsupported('No target identifier');
      body.bookerId = ctx.bookerId;
    }
  }
  if (action === 'resize') body.expectedParty = cmd.expect;
  if (action === 'move') {
    body.meeting = 'Meeting ' + key;
    body.meetUntil = cmd.meet_until === undefined ? ctx.meetUntil : ctx.iso(cmd.meet_until);
    if (!body.meetUntil) throw new Unsupported('No observed check-in deadline');
  }
  if (action === 'set_waitlist') body.action = cmd.value ? 'enable_waitlist' : 'disable_waitlist';
  return { method:'POST', path:path + '/actions', body };
}

const refusals = new Map(Object.entries({
  forbidden:'not_permitted', hosting:'not_permitted', not_found:'unavailable',
  key_conflict:'key_conflict', refresh_checkpoint:'stale_revision',
  traveler_must_confirm_change:'needs_confirmation', joining_closed:'closed',
  approval_closed:'closed', party_unavailable:'invalid_party', full:'no_whole_party_fit',
  waitlist:'no_whole_party_fit', request:'wrong_state', party_mismatch:'party_mismatch',
  no_pending_request:'wrong_state', no_active_request:'wrong_state',
  no_active_change:'wrong_state', request_changed:'wrong_state', already_current:'wrong_state',
  unavailable:'unavailable', ended:'ended',
}));
const successful = new Set(['pending','approved','checked_in','held','waitlisted','withdrawn',
  'started','moved','open','paused','waitlist_enabled','waitlist_disabled']);

// 4234 returns the stored JSON verbatim on retry. Do not invent a replay
// indicator or augment a command reply from a subsequent read.
export function actionReply(status, data) {
  const outcome = data?.outcome;
  if (status === 200 && !data?.error && (successful.has(outcome) ||
      (outcome === 'ended' && data.action === 'end'))) {
    const result = { outcome:'ok' };
    if (data.checkpoint !== undefined) result.plan_checkpoint = data.checkpoint;
    if (data.party !== undefined) {
      if (['approve','offer'].includes(data.action)) result.target = { actual_party:data.party };
      else result.actual_party = data.party;
    }
    if (data.replayed !== undefined) result.replayed = data.replayed;
    return result;
  }
  const label = data?.error ?? outcome ?? 'HTTP ' + status;
  return { outcome:'rejected', reason:refusals.get(label) ?? label };
}
