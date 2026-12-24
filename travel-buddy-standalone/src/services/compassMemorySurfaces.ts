/**
 * compassMemorySurfaces — the client for Compass's owner-only memory surfaces
 * (testing-mode WP-12, flows COMP-F16 and COMP-F17).
 *
 *   GET  /api/compass/me/passport/remembers          §12 "What Portava Remembers"
 *   POST /api/compass/me/passport/remembers/forget   forget an item
 *   POST /api/compass/me/passport/remembers/correct  correct an inferred item
 *   GET  /api/compass/me/recaps?kind=…               §5 Personal Recaps
 *   GET  /api/compass/me/on-this-day                 §5 On This Day
 *
 * Every read is owner-only on the server (the session is the subject; nothing
 * here sends a user id). FAILURE HONESTY (DV-83): a failed request is an
 * `{ ok: false }` result, never an empty surface, and a group or section the
 * server could not read arrives marked `unavailable` — the screens show that
 * as "couldn't load", never as "nothing remembered".
 */
import { detailSession, type MemoryDetailAccess } from './memoryOwnerRequest.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts'; import { codeLabel, tr } from '../i18n/index.ts';

export type MemorySurfaceError = 'not_configured' | 'unauthenticated' | 'network' | 'server' | 'invalid';

export type MemorySurfaceResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: MemorySurfaceError; status?: number; message?: string };

async function call<T>(
  method: 'GET' | 'POST', path: string, access: MemoryDetailAccess,
  map: (raw: Record<string, unknown>) => T | null, body?: object,
): Promise<MemorySurfaceResult<T>> {
  if (!process.env.EXPO_PUBLIC_API_BASE_URL) return { ok: false, error: 'not_configured' };
  try {
    const res = await fetchOwnedApi(path, {
      method, body, owner: detailSession(access), signal: access.signal, isCurrent: access.isCurrent,
    });
    if (!res.ok) {
      const error = res.status === 401 ? 'unauthenticated' : res.status === 400 ? 'invalid' : 'server';
      return { ok: false, error, status: res.status, message: res.status === 409
        ? tr('compass.couldNotConfirmChangeReopenMemories') : undefined };
    }
    const raw = obj(await res.json());
    if (!access.isCurrent() || access.signal.aborted) return { ok: false, error: 'unauthenticated' };
    if (method === 'GET' && (raw.ownerId !== access.viewerId || raw.visibility !== 'owner_only'
      || !Array.isArray(raw.unavailable) || !Array.isArray(raw.notes))) return { ok: false, error: 'server' };
    const data = map(raw);
    if (!data) return { ok: false, error: 'server', message: method === 'POST'
      ? tr('compass.couldNotConfirmChangeReopenMemories2') : undefined };
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'network' };
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

// ── §12 What Portava Remembers ───────────────────────────────────────────────

export type Availability = 'ok' | 'unavailable';

export interface RememberedItem {
  id: string;
  group: string;
  label: string;
  title: string;
  detail: string | null;
  isInferred: boolean;
  inferredNote: string | null;
  visibility: string;
  subjectType: string;
  subjectId: string;
  memoryType: string | null;
  canForget: boolean;
  canCorrect: boolean;
  /** Why Correct is not offered (e.g. "Edit this in your profile settings."). */
  correctNote: string | null;
}

export interface RememberedGroup {
  group: string;
  label: string;
  description: string;
  items: RememberedItem[];
  availability: Availability;
}

export interface RememberedSurface {
  groups: RememberedGroup[];
  notes: string[];
  unavailable: string[];
}

function mapItem(raw: unknown): RememberedItem | null {
  const r = obj(raw);
  const id = str(r.id);
  const title = str(r.title);
  if (!id || !title) return null;
  const controls = obj(r.controls);
  const correct = obj(controls.correct);
  const forget = obj(controls.forget);
  return {
    id,
    group: str(r.group) ?? '',
    label: str(r.label) ?? '',
    title,
    detail: str(r.detail),
    isInferred: r.isInferred === true,
    inferredNote: str(r.inferredNote),
    visibility: str(r.visibility) ?? 'private',
    subjectType: str(r.subjectType) ?? '',
    subjectId: str(r.subjectId) ?? '',
    memoryType: str(r.memoryType),
    canForget: forget.supported === true,
    canCorrect: correct.supported === true,
    correctNote: str(correct.note),
  };
}

export function mapRememberedSurface(raw: unknown): RememberedSurface {
  const o = obj(raw);
  const groups: RememberedGroup[] = arr(o.groups).map((g) => {
    const b = obj(g);
    return {
      group: str(b.group) ?? '',
      label: str(b.label) ?? '',
      description: str(b.description) ?? '',
      items: arr(b.items).map(mapItem).filter((i): i is RememberedItem => i !== null),
      // A server that predates the field reports nothing about read health; its
      // groups are shown as read. The server in this tree always sends it.
      availability: b.availability === 'unavailable' ? 'unavailable' : 'ok',
    };
  });
  return {
    groups,
    notes: arr(o.notes).filter((n): n is string => typeof n === 'string'),
    unavailable: arr(o.unavailable).filter((n): n is string => typeof n === 'string'),
  };
}

export function fetchRemembered(access: MemoryDetailAccess): Promise<MemorySurfaceResult<RememberedSurface>> {
  return call('GET', '/api/compass/me/passport/remembers', access, raw => {
    if (!Array.isArray(raw.groups) || !raw.groups.length) return null;
    const surface = mapRememberedSurface(raw);
    const groups = new Set<string>();
    const ids = new Set<string>();
    for (const [index, group] of surface.groups.entries()) {
      const block = obj(raw.groups[index]);
      if (!group.group || groups.has(group.group) || !Array.isArray(block.items)
        || block.items.length !== group.items.length
        || (block.availability !== 'ok' && block.availability !== 'unavailable')
        || (group.availability === 'unavailable') !== surface.unavailable.includes(group.group)) return null;
      groups.add(group.group);
      for (const item of group.items) {
        if (item.group !== group.group || ids.has(item.id)
          || (item.group !== 'derived_memory' && (item.canCorrect || (item.canForget && (!item.subjectType || !item.subjectId))))) return null;
        ids.add(item.id);
      }
    }
    return surface;
  });
}

/** Derived items carry their projection id as `id`; source items are addressed by subject. */
function targetOf(item: RememberedItem): Record<string, string> {
  if (item.group === 'derived_memory') return { projectionId: item.id };
  return { subjectType: item.subjectType, subjectId: item.subjectId, ...(item.memoryType ? { memoryType: item.memoryType } : {}) };
}

export interface MemoryActionAck { message: string }

export function forgetRemembered(item: RememberedItem, access: MemoryDetailAccess): Promise<MemorySurfaceResult<MemoryActionAck>> {
  if (!item.canForget) return Promise.resolve({ ok: false, error: 'invalid' });
  const behavior = item.subjectType.startsWith('passport:') && item.group !== 'derived_memory'
    ? 'suppress_from_view' : 'suppress_no_regen';
  return call('POST', '/api/compass/me/passport/remembers/forget', access, raw =>
    raw.forgotten === true && raw.corrected !== true && raw.sourceDeleted !== true
      && (raw.behavior == null || raw.behavior === behavior)
      ? { message: str(raw.message) ?? tr('compass.removedFromThisView') } : null, targetOf(item));
}

export function correctRemembered(item: RememberedItem, correctedValue: string, access: MemoryDetailAccess): Promise<MemorySurfaceResult<MemoryActionAck>> {
  if (!item.canCorrect || item.group !== 'derived_memory' || !correctedValue.trim()) return Promise.resolve({ ok: false, error: 'invalid' });
  return call('POST', '/api/compass/me/passport/remembers/correct', access, raw =>
    raw.corrected === true && raw.correctedValue === correctedValue && raw.forgotten !== true
      ? { message: str(raw.message) ?? tr('compass.correctionRecorded') } : null, { ...targetOf(item), correctedValue });
}

// ── §5 Personal Recaps + On This Day ─────────────────────────────────────────

export interface RecapItem {
  id: string;
  label: string;
  title: string;
  detail: string | null;
  occurredAt: string | null;
  isInferred: boolean;
}

export interface RecapView {
  /** False when the server's `memory_recaps` flag is off: the surface is not turned on. */
  enabled: boolean;
  windowLabel: string;
  sections: Array<{ group: string; label: string; items: RecapItem[] }>;
  notes: string[];
  unavailable: string[];
}

export interface OnThisDayView {
  enabled: boolean;
  items: RecapItem[];
  notes: string[];
  unavailable: string[];
}

function mapRecapItem(raw: unknown): RecapItem | null {
  const r = obj(raw);
  const id = str(r.id);
  const title = str(r.title);
  if (!id || !title) return null;
  return { id, label: str(r.label) ?? '', title, detail: str(r.detail), occurredAt: str(r.occurredAt), isInferred: r.isInferred === true };
}

const items = (v: unknown): RecapItem[] => arr(v).map(mapRecapItem).filter((i): i is RecapItem => i !== null);
const strings = (v: unknown): string[] => arr(v).filter((n): n is string => typeof n === 'string');

export function mapRecap(raw: unknown): RecapView {
  const o = obj(raw);
  return {
    enabled: o.enabled === true,
    windowLabel: str(obj(o.window).label) ?? '',
    sections: arr(o.sections).map((sec) => {
      const s = obj(sec);
      return { group: str(s.group) ?? '', label: str(s.label) ?? '', items: items(s.items) };
    }),
    notes: strings(o.notes),
    unavailable: strings(o.unavailable),
  };
}

export function mapOnThisDay(raw: unknown): OnThisDayView {
  const o = obj(raw);
  return { enabled: o.enabled === true, items: items(o.items), notes: strings(o.notes), unavailable: strings(o.unavailable) };
}

export type RecapRequest =
  | { kind: 'year'; year: number }
  | { kind: 'month'; year: number; month: number };

function validRecap(raw: Record<string, unknown>) {
  return raw.published === false && typeof raw.enabled === 'boolean';
}

export function fetchRecap(req: RecapRequest, access: MemoryDetailAccess): Promise<MemorySurfaceResult<RecapView>> {
  const qs = new URLSearchParams({ kind: req.kind, year: String(req.year) });
  if (req.kind === 'month') qs.set('month', String(req.month));
  return call('GET', `/api/compass/me/recaps?${qs.toString()}`, access, raw => {
    if (!validRecap(raw) || raw.kind !== req.kind || !Array.isArray(raw.sections)) return null;
    const window = obj(raw.window);
    if (!raw.enabled) return raw.sections.length === 0 && window.from === null && window.to === null ? mapRecap(raw) : null;
    const month = req.kind === 'month' ? req.month - 1 : 0;
    const from = Date.UTC(req.year, month, 1);
    const to = Date.UTC(req.year, req.kind === 'month' ? month + 1 : 12, 1);
    if (window.from !== new Date(from).toISOString() || window.to !== new Date(to).toISOString()) return null;
    const recap = mapRecap(raw);
    for (const [index, section] of recap.sections.entries()) {
      const rows = obj(raw.sections[index]).items;
      if (!section.group || !Array.isArray(rows) || section.items.length !== rows.length) return null;
      // Derived sections use the server's windowed projection. Dated sources
      // must independently match the selected half-open UTC interval.
      if (section.group !== 'derived_memory' && section.items.some(item => {
        const at = Date.parse(item.occurredAt ?? '');
        return !(at >= from && at < to);
      })) return null;
    }
    return recap;
  });
}

export function fetchOnThisDay(now: Date, access: MemoryDetailAccess): Promise<MemorySurfaceResult<OnThisDayView>> {
  return call('GET', '/api/compass/me/on-this-day', access, raw => {
    const date = obj(raw.date);
    if (!validRecap(raw) || date.month !== now.getUTCMonth() + 1 || date.day !== now.getUTCDate()
      || !Array.isArray(raw.items) || (!raw.enabled && raw.items.length > 0)) return null;
    const view = mapOnThisDay(raw);
    if (view.items.length !== raw.items.length || view.items.some(item => {
      const at = new Date(item.occurredAt ?? '');
      return at.getUTCMonth() !== now.getUTCMonth() || at.getUTCDate() !== now.getUTCDate()
        || at.getUTCFullYear() >= now.getUTCFullYear();
    })) return null;
    return view;
  });
}

/** Owner-facing names for the sources a surface may report unavailable. */
export const SOURCE_LABELS: Record<string, string> = {
  derived_memory: tr('compass.whatPortavaFiguredOut'),
  profile: tr('compass.aboutYou'),
  preferences: tr('compass.yourInterests'),
  saved_content: tr('compass.savedCreated'),
  saved_compass_memory: tr('compass.savedCompassMemories'),
  shared_moment: tr('compass.sharedMoments'),
  availability: codeLabel('availability'),
};
