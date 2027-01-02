/**
 * The pictures of the NOW page. `GET /media/world` sends no picture with a place, `GET /media/map` sends ONE for each:
 * the cover the server chose after every gate it applies to this viewer (state/mediaMapCover.ts). This reads the second
 * for the places of the first.
 *
 * From the network, not from the offline cache: this page says "now", and a picture kept from an earlier day is not
 * that. Every picture comes with its own age, and the page prints it. When nothing could be read there are no covers,
 * and the page is drawn without them. After a block or a change of account the old ones are gone at once.
 */
import { useEffect, useState } from 'react';
import { useInputAccountEpoch } from '../../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { fetchMediaMap } from '../services/mediaProjection.ts';
import { clusterCoverImage } from '../state/mediaMapCover.ts';

export interface NowCover {
  uri: string;
  /** Minutes since the picture was taken. Null when the server did not say. */
  ageMinutes: number | null;
}

export type NowCovers = ReadonlyMap<string, NowCover>;

const NONE: NowCovers = new Map();

export function useNowCovers({ city, wanted, refreshKey = null }: { city: string | null; wanted: boolean; refreshKey?: string | null }): NowCovers {
  const epoch = useInputAccountEpoch(), scope = `${epoch}|${city ?? ''}`;
  const [found, setFound] = useState<{ scope: string; covers: NowCovers }>({ scope, covers: NONE });
  useEffect(() => {
    if (!wanted) return undefined;
    const controller = new AbortController();
    void fetchMediaMap({ city, signal: controller.signal }).then((r) => {
      if (controller.signal.aborted || !r.ok) return;
      const covers = new Map<string, NowCover>(), now = Date.now();
      for (const cluster of r.data.clusters) {
        const uri = clusterCoverImage(cluster), taken = Date.parse(cluster.cover?.capturedAt ?? '');
        if (uri) covers.set(cluster.placeId, { uri, ageMinutes: Number.isFinite(taken) ? Math.max(0, Math.floor((now - taken) / 60000)) : null });
      }
      setFound({ scope, covers });
    }).catch(() => {});
    return () => controller.abort();
  }, [wanted, city, scope, refreshKey]);
  return found.scope === scope ? found.covers : NONE;
}
