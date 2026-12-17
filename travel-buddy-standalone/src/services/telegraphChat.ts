/**
 * Telegraph Chat Suggestions — mobile service layer.
 * Wraps all /api/threads/:threadId/telegraph/* endpoints.
 */

import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts';
import { captureMessagingOwnerRequest } from './messagingOwnerRequest.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface TelegraphSuggestion {
  id: string;
  intent_type: string;
  title: string;
  reason: string;
  category: string;
  action_type: 'add_to_plan' | 'create_meetup' | 'start_time_poll' | 'view_place';
  location_context: string | null;
  time_context: string | null;
  trip_id?: string | null;
  created_at: string;
  expires_at: string;
}

export interface MeetupPrefill {
  title: string;
  location: string;
  suggestedTime: string | null;
  tripId: string | null;
  threadId: string;
}

export interface TelegraphChatSettings {
  show_telegraph_dm: boolean;
  show_telegraph_trip: boolean;
  show_telegraph_circle: boolean;
}

// ── API calls ─────────────────────────────────────────────────────────────────

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);

async function suggestionsRequest(threadId: string, context: OwnedApiContext,
  action?: { id: string; name: string }, body?: object) {
  const owner = context.owner ?? captureMessagingOwnerRequest();
  if (!owner?.isCurrent() || !isId(threadId) || (action && !isId(action.id))) return null;
  const suffix = action ? '/' + action.id + '/' + action.name : '';
  try {
    const response = await fetchOwnedApi('/api/threads/' + threadId + '/telegraph/suggestions' + suffix, {
      ...context, owner, method: action || body ? 'POST' : 'GET', body,
    });
    if (!response.ok || response.status !== 200) return null;
    const result = await response.json();
    if (result?.userId !== owner.ownerId || result.threadId !== threadId || !owner.isCurrent()) return null;
    if (action && (result.ok !== true || result.suggestionId !== action.id)) return null;
    return result;
  } catch { return null; }
}

export async function getTelegraphSuggestions(
  threadId: string, messageId?: string, context: OwnedApiContext = {},
): Promise<TelegraphSuggestion[]> {
  // Only a server-issued message ID may trigger generation. Never transmit a draft.
  const result = await suggestionsRequest(threadId, context, undefined, isId(messageId) ? {messageId} : undefined);
  if (!Array.isArray(result?.suggestions)) return [];
  const cards = new Map<string, TelegraphSuggestion>();
  for (const row of result.suggestions) {
    if (!isId(row?.id) || !(Date.parse(row.expires_at) > Date.now())
      || typeof row.category !== 'string' || typeof row.title !== 'string' || typeof row.reason !== 'string'
      || !['view_place','add_to_plan','start_time_poll','create_meetup'].includes(row.action_type)
      || row.trip_id != null && !isId(row.trip_id)) continue;
    cards.set(row.id, row);
  }
  return [...cards.values()];
}

export async function dismissSuggestion(
  threadId: string, suggestionId: string, context: OwnedApiContext = {},
): Promise<boolean> {
  return !!await suggestionsRequest(threadId, context, {id:suggestionId, name:'dismiss'});
}

export async function addSuggestionToPlan(
  threadId: string, suggestionId: string, tripId: string,
  opts?: { title?: string; dayDate?: string; startsAt?: string }, context: OwnedApiContext = {},
): Promise<{ ok: boolean; planItemId?: string; error?: string }> {
  if (!isId(tripId)) return {ok:false};
  const result = await suggestionsRequest(threadId, context, {id:suggestionId, name:'add-to-plan'}, {tripId, ...opts});
  return result?.tripId === tripId && isId(result.planItem?.id)
    ? {ok:true, planItemId:result.planItem.id} : {ok:false};
}

export async function getSuggestionMeetupPrefill(
  threadId: string, suggestionId: string, context: OwnedApiContext = {},
): Promise<MeetupPrefill | null> {
  const result = await suggestionsRequest(threadId, context, {id:suggestionId, name:'create-meetup'});
  const prefill = result?.prefill;
  return prefill?.threadId === threadId && typeof prefill.title === 'string'
    && typeof prefill.location === 'string' && (prefill.tripId === null || isId(prefill.tripId)) ? prefill : null;
}

export async function startTimePoll(
  threadId: string, suggestionId: string, opts?: { options?: string[]; question?: string }, context: OwnedApiContext = {},
): Promise<{ ok: boolean; messageId?: string; error?: string }> {
  const result = await suggestionsRequest(threadId, context, {id:suggestionId, name:'start-poll'}, opts);
  return isId(result?.messageId) ? {ok:true, messageId:result.messageId} : {ok:false};
}

async function chatSettings(context: OwnedApiContext, patch?: Partial<TelegraphChatSettings>): Promise<TelegraphChatSettings | null> {
  const owner = context.owner ?? captureMessagingOwnerRequest();
  if (!owner?.isCurrent()) return null;
  try {
    const response = await fetchOwnedApi('/api/me/telegraph-chat-settings', {
      ...context, owner, method: patch ? 'PATCH' : 'GET', body: patch,
    });
    if (!response.ok || response.status !== 200) return null;
    const result = await response.json();
    if (result?.ok !== true || result.userId !== owner.ownerId || !owner.isCurrent()) return null;
    const row = result.settings;
    if (typeof row?.show_telegraph_dm !== 'boolean' || typeof row.show_telegraph_trip !== 'boolean'
      || typeof row.show_telegraph_circle !== 'boolean') return null;
    if (patch && Object.entries(patch).some(([key,value]) => row[key] !== value)) return null;
    return {show_telegraph_dm:row.show_telegraph_dm, show_telegraph_trip:row.show_telegraph_trip, show_telegraph_circle:row.show_telegraph_circle};
  } catch { return null; }
}

export function getTelegraphChatSettings(context: OwnedApiContext = {}) {
  return chatSettings(context);
}

export async function updateTelegraphChatSettings(
  settings: Partial<TelegraphChatSettings>,
  context: OwnedApiContext = {},
  confirmed?: (row: TelegraphChatSettings) => void,
): Promise<boolean> {
  const saved = await chatSettings(context, settings);
  if (!saved) return false;
  confirmed?.(saved);
  return true;
}
