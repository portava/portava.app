/** Runs services/moderation/returningAccounts.ts once a minute. While its switch is off, one read of the switch is all. */
import { boundedServiceFetch } from './boundedServiceFetch.js';
import { logger } from './logger.js';
import { getServiceClient } from './supabase.js';
import { sweepReturningAccounts, type SweepResult } from '../services/moderation/returningAccounts.js';
import { apiShutdown } from "./apiShutdown.js";
const EVERY_MS = 60_000, FIRST_MS = 45_000;
const state = { lastAttemptAt: null as string | null, lastSuccessAt: null as string | null, consecutiveFailures: 0, last: null as SweepResult | null };
export const getReturningAccountsSweepStatus = () => ({ ...state });
export async function runReturningAccountsSweep(sc: any = getServiceClient(boundedServiceFetch())): Promise<typeof state> {
  state.lastAttemptAt = new Date().toISOString();
  try {
    if (!sc) throw new Error('Service unavailable');
    state.last = await sweepReturningAccounts(sc);
    if (state.last.why === 'no_key') throw new Error('BAN_RETURN_KEY is missing'); // switched on, and nobody is recognised
    state.lastSuccessAt = new Date().toISOString(); state.consecutiveFailures = 0;
    if (state.last.found + state.last.failed > 0) logger.info(state.last, 'returning accounts');
  } catch (err) { state.consecutiveFailures++; logger.warn({ err }, 'the look for returning accounts failed'); }
  return { ...state };
}
let timer: ReturnType<typeof setTimeout> | null = null, generation = 0;
export function startReturningAccountsSweep(): void {
  if (timer) return;
  const mine = ++generation, tick = () => { apiShutdown.job(() => runReturningAccountsSweep().finally(() => { if (mine === generation) { timer = setTimeout(tick, EVERY_MS); timer.unref?.(); } })); };
  timer = setTimeout(tick, FIRST_MS); timer.unref?.();
}
export function stopReturningAccountsSweep(): void { generation++; if (timer) clearTimeout(timer); timer = null; }
