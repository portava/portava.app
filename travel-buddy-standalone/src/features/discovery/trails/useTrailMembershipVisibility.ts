import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { usePeopleSearchActivity } from '../../../hooks/usePeopleSearchActivity.ts';
import { currentDiscoveryScope, viewerKeyForUser, isCurrentDiscoveryScope, onDiscoveryScopeChange } from '../../../services/discoveryViewerScope.ts';
import { type RelatedTrail, type Trail, type TrailModuleItem, type recheckTrailMembership } from './trailsApi.ts';

type Read = typeof recheckTrailMembership;
const readEpoch = () => currentDiscoveryScope().epoch;
const key = (item: TrailModuleItem) => JSON.stringify([item.id, item.sourceType, item.sourceId]);

/** The serving endpoints are for a deliberate open or More. Only this side-effect-free
 * projection can authorize a cached link across a visibility change. */
export function useTrailMembershipVisibility(trailId: string, viewerId: string | null | undefined, visible: boolean, ready: boolean,
  items: TrailModuleItem[], hasRelated: boolean, read: Read) {
  const activity = usePeopleSearchActivity(visible);
  const epoch = useSyncExternalStore(onDiscoveryScopeChange, readEpoch);
  const scope = useMemo(currentDiscoveryScope, [epoch]);
  const sequence = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ trailId: string; generation: number; epoch: number; items: TrailModuleItem[]; relatedRequested: boolean;
    trail: Trail | null; allowed: Map<string, string | null | undefined>; related: Set<string>; links?: RelatedTrail[] } | null>(null);
  const current = useCallback((generation: number) =>
    activity.isCurrent(generation) && (viewerId === undefined || scope.viewer === viewerKeyForUser(viewerId)) && isCurrentDiscoveryScope(scope), [activity.isCurrent, scope, viewerId]);

  useEffect(() => {
    const turn = ++sequence.current;
    const generation = activity.generation;
    if (!visible || !ready || !current(generation)) { setAnswer(null); return; }
    const fresh = () => turn === sequence.current && current(generation);
    const check = async () => {
      const ids = [...new Set(items.map(item => item.id))];
      const allowed = new Map<string, string | null | undefined>(), related = new Set<string>();
      let trail: Trail | null = null;
      let links: RelatedTrail[] | undefined;
      for (let start = 0; start < Math.max(1, ids.length); start += 100) {
        if (!fresh()) return;
        const response = await read(trailId, ids.slice(start, start + 100), hasRelated && start === 0);
        if (!fresh()) return;
        if (response.state !== 'ok') throw new Error('visibility unavailable');
        trail = response.data.trail;
        if (hasRelated && start === 0) links = response.data.related;
        for (const item of response.data.members) allowed.set(key(item), item.placeName);
        for (const id of response.data.relatedIds) related.add(id);
      }
      if (fresh()) setAnswer({ trailId, generation, epoch, items, relatedRequested: hasRelated, trail, allowed, related, links });
    };
    void check().catch(() => {
      if (fresh()) setAnswer({ trailId, generation, epoch, items, relatedRequested: hasRelated, trail: null, allowed: new Map(), related: new Set() });
    });
    return () => { sequence.current++; };
  }, [activity.generation, visible, ready, current, items, hasRelated, read, trailId, attempt, epoch]);

  const proof = visible && activity.available && current(activity.generation) && answer?.trailId === trailId && answer.generation === activity.generation && answer.epoch === epoch && answer.items === items
    && answer.relatedRequested === hasRelated ? answer : null;
  const verifyPress = async (item: TrailModuleItem | null, relation?: RelatedTrail) => {
    const generation = activity.generation, turn = sequence.current;
    if (!proof?.trail || !current(generation)) return false;
    try {
      const result = await read(trailId, item ? [item.id] : [], !!relation);
      if (!current(generation) || turn !== sequence.current) return false;
      if (result.state === 'ok' && (item ? result.data.members.some(candidate => key(candidate) === key(item))
        : relation && (result.data.related
          ? result.data.related.some(edge => edge.trail.id === relation.trail.id && edge.edgeType === relation.edgeType && edge.direction === relation.direction)
          : result.data.relatedIds.includes(relation.trail.id)))) return true;
    } catch { /* An unreachable source cannot authorize an old link. */ }
    if (current(generation) && turn === sequence.current) { setAnswer(null); setAttempt(n => n + 1); }
    return false;
  };
  return {
    trail: proof?.trail, failed: !!proof && !proof.trail,
    draftVisible: visible && activity.available && current(activity.generation) && !(proof && !proof.trail),
    allowFreshDetail: visible && activity.available && current(activity.generation) && activity.generation === 0 && !proof,
    permits: (item: TrailModuleItem) => proof?.allowed.has(key(item)) === true,
    placeName: (item: TrailModuleItem) => proof?.allowed.get(key(item)),
    relatedLinks: proof?.links,
    permitsRelated: (id: string) => proof?.related.has(id) === true,
    verifyPress, retry: () => setAttempt(n => n + 1),
  };
}
