import { Unsupported } from './admission.mjs';
import { iso } from './observations.mjs';

// Public plans cannot name cohosts at publication. Use the product's
// invitation and acceptance sequence (4248), never a direct role update.
export async function publish(o, params, { send, id, handle }) {
  const [host, ...others] = o.hosts;
  const outing = id('outing',o.id);
  const result = await send(host, '/roam/publications', {
    id:outing, postId:id('post',o.id), placeId:id('venue',o.venue),
    activity:o.tag, zone:'UTC', meeting:o.venue, capacity:o.capacity,
    cohosts:[], allowLate:o.late_admission, waitlistEnabled:o.waitlist,
    holdSeconds:params.HOLD_CAP * 60, reconfirmSeconds:params.RECONFIRM_CAP * 60,
    startsAt:iso(o.start), endsAt:iso(o.end), requestUntil:iso(o.request_until),
    decisionUntil:iso(o.decision_until), meetUntil:iso(o.meet_until),
  });
  if (result.status !== 200 || result.body?.outingId !== outing || result.body?.outcome !== 'published')
    throw new Unsupported('Public outing setup refused for ' + o.id);
  const path = '/roam/outings/' + outing + '/host-invites';
  for (const other of others) {
    const invite = { id:id('invite',o.id,other), checkpoint:1 };
    const sent = await send(host,path,{...invite,action:'invite',handle:handle(other)});
    if (sent.status !== 200 || sent.body?.id !== invite.id || sent.body?.state !== 'pending')
      throw new Unsupported('Missing cohost invitation for ' + o.id);
    const accepted = await send(other,path,{...invite,action:'accept'});
    if (accepted.status !== 200 || accepted.body?.state !== 'accepted')
      throw new Unsupported('Cohost acceptance refused for ' + o.id);
  }
}

export async function reviewedCard(cmd,o,{send,id,now}) {
  if (!Number.isSafeInteger(now)) throw new Unsupported('Missing review tick');
  const scheduled = now < o.start;
  const route = scheduled ? '/roam/upcoming-plans' : '/roam/live-plans';
  const placeId = id('venue',o.venue);
  const result = await send(cmd.actor,route,{
    opened:true,city:o.city,party:cmd.party,placeId,
  });
  const card = result.status === 200 && result.body?.cards?.find(c =>
    c.id === id('outing',o.id) && c.venue === placeId && c.party === cmd.party &&
    c.checkpoint === cmd.checkpoint && Boolean(c.upcoming) === scheduled &&
    Boolean(c.waitlist) === (cmd.op === 'join_waitlist'));
  if (!card?.card) throw new Unsupported('No matching public card for ' + o.id);
  return card.card;
}
