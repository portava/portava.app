import { signedIn, type Context } from './browserOwner.ts';
import { getMyThreads, sendMessage } from '../services/messaging.ts';
import { listMyTrips } from '../services/trips.ts';
import { createPlanItem } from '../features/trips/planning/tripPlan.ts';
import { securePage, validDay } from './browserTools.ts';
import { primaryIdentityText, withoutHandleAsName } from './displayIdentity.ts';

export type Choice = { id: string; name: string; detail: string };
export async function destinations(ctx: Context, chat: boolean): Promise<Choice[]> {
  const owner = signedIn(ctx);
  if (!chat) {
    const trips = await listMyTrips({ owner, isCurrent: ctx.current });
    return trips.map(t => ({ id: t.id, name: t.title, detail: [t.destinationCity, t.startDate].filter(Boolean).join(' · ') }));
  }
  const result = await getMyThreads(owner);
  if (!result.ok || !result.data) throw Error('Chats unavailable');
  return result.data.threads.filter(t => typeof t.isE2ee === 'boolean' && !t.archivedAt).map(t => {
    const members = t.otherMembers.map(withoutHandleAsName);
    const title = t.title?.trim();
    const handles = members.slice(0, 3).flatMap(m => m.handle && (title || m.name) ? [`@${m.handle}`] : []);
    return {
      id: t.id, name: title || members.map(m => primaryIdentityText(m)).join(', ') || 'Telegraph',
      detail: [t.threadType, ...handles].join(' · '),
    };
  });
}
export async function shareToThread(ctx: Context, choice: Choice, url: string, clientId: string) {
  if (!securePage(url)) throw Error('Invalid link');
  const owner = signedIn(ctx);
  const result = await getMyThreads(owner);
  const thread = result.ok && result.data?.threads.find(t => t.id === choice.id);
  if (!thread || typeof thread.isE2ee !== 'boolean' || !ctx.current() || !owner.isCurrent()) throw Error('Check the conversation');
  const sent = await sendMessage(thread.id, url, { isE2ee: thread.isE2ee, clientId }, owner);
  if (!sent.ok) throw Error('Send not confirmed');
}
export async function saveStop(ctx: Context, trip: Choice, title: string, url: string, day: string, confirmed: boolean) {
  if (!title.trim() || !securePage(url) || (day && !validDay(day))) throw Error('Invalid stop');
  const owner = signedIn(ctx);
  await createPlanItem(trip.id, {
    title: title.trim(), category: 'other', status: confirmed ? 'confirmed' : 'tentative',
    sourceType: 'manual', privacyScope: 'private', notes: url, ...(day ? { dayDate: day } : {}),
  }, { owner, isCurrent: ctx.current });
}
