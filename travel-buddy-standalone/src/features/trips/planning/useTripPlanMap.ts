import { useEffect, useMemo, useState } from 'react';
import type { TripPlanItem } from '../../../types/models.ts'; import { ownLayoverOf } from '../../../lib/layoverPlanSource.ts'; import { isUnplacedLayover } from '../map/usePlanMapLayovers.ts';

type Read = (tripId: string) => Promise<TripPlanItem[]>;

// A display filter may remove a map stop. Only the map response may add one. A layover without a place is no stop: useTripPlanMap adds the viewer's own (TR425).
export function visibleMapStops(tripId: string, rows: TripPlanItem[], visible: TripPlanItem[]) {
  const ids = new Set(visible.filter(i => i.tripId === tripId && (i.locationIsPrivate === false || isUnplacedLayover(i))).map(i => i.id));
  return rows.filter(i => i?.tripId === tripId && ids.has(i.id) && (i.locationIsPrivate === false || isUnplacedLayover(i)));
}

export function useTripPlanMap(tripId: string, viewer: string, plan: TripPlanItem[], enabled: boolean, read: Read) {
  const [attempt, setAttempt] = useState(0);
  // Each visit, plan replacement or explicit retry owns exactly one result.
  const scope = useMemo(() => ({ tripId, viewer, plan, enabled, attempt, read }),
    [tripId, viewer, plan, enabled, attempt, read]);
  const [result, setResult] = useState<{ scope: typeof scope; rows: TripPlanItem[] | null } | null>(null);
  const active = enabled && !!tripId && !!viewer && plan.length > 0;
  useEffect(() => {
    if (!active) {
      setResult(null);
      return;
    }
    let current = true;
    async function load() {
      try {
        const rows = await scope.read(scope.tripId);
        if (current) setResult({ scope, rows: Array.isArray(rows) ? rows : null });
      } catch {
        if (current) setResult({ scope, rows: null });
      }
    }
    void load();
    return () => { current = false; };
  }, [active, scope]);
  const own = active && result?.scope === scope ? result : null; const layovers = active ? plan.filter(i => isUnplacedLayover(i) && ownLayoverOf(i, viewer) !== null) : []; // from the plan, not from the shared map, which has nobody's
  return {
    rows: layovers.length > 0 ? [...(own?.rows ?? []), ...layovers] : own?.rows ?? [],
    loading: active && !own,
    failed: own?.rows === null,
    retry: () => setAttempt(n => n + 1),
  };
}
