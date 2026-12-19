import { currentSocialVersion } from '../../hooks/useSocialVersion.ts';
import { captureMessagingOwnerRequest, messagingOwnerToken } from '../../services/messagingOwnerRequest.ts';
import type { MessagingOwnerRequest } from '../../services/observedOwnerSnapshot.ts';
import { onDiscoveryScopeChange } from '../../services/discoveryViewerScope.ts';
import type { SharedContextProjection } from '../../services/passportSharedContext.ts';
import { getPassportProjection } from '../../services/passportProjection.ts';

/**
 * Build the §18 Compass prompt from a shared-context projection. Pure — no I/O.
 * Uses only the permitted handoff seed (coarse city, tonight's overlap window,
 * shared intents); it never references exact location or private history.
 */
export function buildCompassPrompt(
  ctx: SharedContextProjection,
  otherName?: string,
): string {
  const h = ctx.compassHandoff;
  const who = otherName?.trim() ? otherName.trim() : 'this traveler';
  const clauses: string[] = [];

  if (h.city) clauses.push(`we're both in ${h.city}`);
  if (h.overlapWindow) clauses.push(`we're both free tonight`);
  if (h.sharedIntents.length > 0) {
    clauses.push(`we both like ${h.sharedIntents.slice(0, 4).join(', ')}`);
  }

  const context =
    clauses.length > 0
      ? `${who} and I have some overlap — ${joinClauses(clauses)}.`
      : `${who} and I share some travel context.`;

  return `${context} What are a few things we could do together that would fit both of us?`;
}

/** Join clauses with commas and a trailing "and" for the last one. */
function joinClauses(clauses: string[]): string {
  if (clauses.length <= 1) return clauses.join('');
  return `${clauses.slice(0, -1).join(', ')} and ${clauses[clauses.length - 1]}`;
}

// The navigation parameter carries only a one-use reference. The actual intent
// belongs to this session and is resolved against a fresh §29 read at dispatch.
export type PassportPlan = {
  owner: MessagingOwnerRequest;
  subject: string;
  source: 'shared_context' | 'home';
  social: number;
  reviewed: string;
  windowEnd: string | null;
  expiresAt: number;
};
const pending = new Map<string, PassportPlan>();
onDiscoveryScopeChange(() => pending.clear());

export function offerPassportPlan(owner: MessagingOwnerRequest, subject: string, name: string | null, context?: SharedContextProjection) {
  if (!subject || !owner.isCurrent() || subject === owner.ownerId) return null;
  if (context && (context.ownerId !== subject || context.viewerId !== owner.ownerId || context.compassHandoff.eligible !== true)) return null;
  const deadline = context?.compassHandoff.overlapWindow?.expiresAt;
  const expiresAt = Math.min(Date.now() + 30_000, deadline ? Date.parse(deadline) : Infinity);
  if (!(expiresAt > Date.now())) return null;
  for (const [key, item] of pending) {
    if (!item.owner.isCurrent() || item.expiresAt <= Date.now()) pending.delete(key);
  }
  if (pending.size >= 8) pending.delete(pending.keys().next().value!);
  const key = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  pending.set(key, { owner, subject, social: currentSocialVersion(), expiresAt, source: context ? 'shared_context' : 'home',
    windowEnd: deadline ?? null, reviewed: planText(name, context) });
  return key;
}

function planText(name: string | null, context?: SharedContextProjection) {
  return context ? buildCompassPrompt(context, name ?? undefined)
    : `Help me make a plan to do something with ${name?.trim() || 'this traveler'}.`;
}

function active(plan: PassportPlan) {
  return plan.owner.isCurrent() && plan.social === currentSocialVersion() && Date.now() < plan.expiresAt;
}

export function takePassportPlan(key: string): PassportPlan | null {
  const item = pending.get(key);
  pending.delete(key);
  return item && active(item) ? item : null;
}

export async function reviewPassportPlan(plan: PassportPlan): Promise<string | null> {
  if (!active(plan)) return null;
  const result = await getPassportProjection(plan.subject);
  if (!active(plan) || !result.ok) return null;
  const { data, overlap } = result;
  if (data.restricted || data.userId !== plan.subject || data.identity.userId !== plan.subject
    || data.actions.can_make_plan !== true) return null;
  if (plan.source === 'shared_context' && (!overlap || overlap.ownerId !== plan.subject
    || (overlap.compassHandoff.overlapWindow?.expiresAt ?? null) !== plan.windowEnd
    || overlap.viewerId !== plan.owner.ownerId || overlap.compassHandoff.eligible !== true || !overlap.facts.length)) return null;
  const prompt = planText(data.identity.name, plan.source === 'shared_context' ? overlap! : undefined);
  return prompt === plan.reviewed ? prompt : null;
}

// The caller passes this separately from the request body. Token refresh can
// outlive a screen, a session or the permitted overlap window.
export function passportDispatch(plan: PassportPlan, mounted: () => boolean) {
  const current = () => mounted() && active(plan);
  return {
    current,
    token: async () => {
      const request = captureMessagingOwnerRequest();
      return request && current() ? messagingOwnerToken(request) : null;
    },
  };
}
