import React, { useCallback, useState, useSyncExternalStore, type RefObject } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { brand, corner } from '../../theme/brand.ts';
import { useBlockedIds } from '../../context/BlockedIdsContext.tsx';
import { onDiscoveryScopeChange } from '../../services/discoveryViewerScope.ts';
import { currentAccountKey } from '../../services/observedOwnerSnapshot.ts';
import type { BuddyProfile } from '../../services/rentABuddy.ts';
import { MenuFocusScope } from '../interaction/MenuFocusScope.tsx';
import { BuddyTile } from './BuddyTile.tsx';
import { widthOf } from './widthOf.ts';

const GAP = 10;

/**
 * How wide each of `count` people stands: one across the column, then rows of `columns`. Whoever is left over at the end
 * shares the last row, so that the wall never ends on a hole.
 */
export function wallWidths(count: number, columns: number, width: number): Array<{ width: number; lead: boolean }> {
  const group = 1 + 2 * columns, part = (n: number) => Math.floor((width - (n - 1) * GAP) / n);
  return Array.from({ length: count }, (_, i) => {
    const at = i % group;
    if (at === 0 || columns === 1) return { width, lead: at === 0 };
    const rowStart = i - ((at - 1) % columns), inRow = Math.min(columns, count - rowStart);
    // One alone keeps the size of a tile only when there is just one column.
    return { width: inRow === 1 ? width : part(inRow), lead: inRow === 1 };
  });
}

/** Who stands large: the first with a photograph among those who would follow, as long as nobody passes a Buddy who is free now. */
export function pictureFirst(buddies: readonly BuddyProfile[], free: ReadonlySet<string>, columns: number): BuddyProfile[] {
  const out = [...buddies], group = 1 + 2 * columns;
  for (let at = 0; at < out.length; at += group) {
    const same = free.has(out[at]!.id);
    let i = at;
    while (i < Math.min(at + group, out.length) && free.has(out[i]!.id) === same && !out[i]!.coverPhotoUrl) i += 1;
    if (i > at && i < Math.min(at + group, out.length) && free.has(out[i]!.id) === same) out.splice(at, 0, ...out.splice(i, 1));
  }
  return out;
}

const useWall = () => {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  // The column is narrower than the window on a desktop, where the sidebar stands beside it.
  const [width, setWidth] = useState(Math.min(windowWidth, 720) - 32);
  // Large text gets the whole width. Two columns would break its names.
  return { width, setWidth, fontScale, columns: width / fontScale < 262 ? 1 : width > 540 ? 3 : 2 };
};

interface BuddyWallProps {
  buddies: BuddyProfile[];
  free: ReadonlySet<string>;
  /** The city on every photograph: for a wall with Buddies of more than one. */
  cities?: boolean;
  /** Where the focus goes when the last of them is hidden. */
  fallback: RefObject<View | null>;
}

/** The people themselves. */
export function BuddyWall({ buddies, free, cities, fallback }: BuddyWallProps) {
  const { width, setWidth, fontScale, columns } = useWall();
  const viewer = useSyncExternalStore(onDiscoveryScopeChange, currentAccountKey);
  const { blockedIds, blockerIds } = useBlockedIds();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [failures, setFailures] = useState<Record<string, { message: string; viewer: unknown }>>({});
  const hide = useCallback((id: string, on: boolean) => setHidden(old => {
    const next = new Set(old);
    if (on) next.add(id); else next.delete(id);
    return next;
  }), []);
  const forget = (id: string) => setFailures(({ [id]: _, ...rest }) => rest);
  // Someone who was blocked a moment ago is still in the list that was read before.
  const shown = pictureFirst(buddies.filter(b => !hidden.has(b.id) && !blockedIds.has(b.userId) && !blockerIds.has(b.userId)), free, columns);
  const sizes = wallWidths(shown.length, columns, width);

  return (
    <View style={s.wall} onLayout={widthOf(setWidth)}>
      <MenuFocusScope order={shown.map(b => b.id)} fallback={fallback}>
        {shown.map((b, i) => (
          <BuddyTile key={b.id} buddy={b} free={free.has(b.id)} width={sizes[i]!.width} lead={sizes[i]!.lead} city={cities ? b.city : null} fontScale={fontScale}
            failure={failures[b.id]?.viewer === viewer ? failures[b.id]?.message : null}
            onDismiss={() => { forget(b.id); hide(b.id, true); }}
            onAccepted={() => forget(b.id)}
            onRestore={(message, by) => { setFailures(old => ({ ...old, [b.id]: { message, viewer: by } })); hide(b.id, false); }} />
        ))}
      </MenuFocusScope>
    </View>
  );
}

/** The shape of the wall while its people are on the way. */
export function BuddyWallSkeleton({ count = 3 }: { count?: number }) {
  const { width, setWidth, columns } = useWall();
  return (
    <View style={s.wall} onLayout={widthOf(setWidth)}>
      {wallWidths(count, columns, width).map((size, i) => (
        <View key={i} style={{ width: size.width, gap: 9 }}>
          <View style={[s.photo, { height: Math.round(size.lead ? Math.max(300, Math.min(430, width * 1.02)) : size.width * 1.24) }]} />
          {!size.lead && <View style={[s.line, { width: '56%' }]} />}
          <View style={[s.line, { width: '78%', height: 12 }]} />
        </View>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  wall: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', columnGap: GAP, rowGap: 22, marginHorizontal: 16 },
  photo: { borderRadius: corner.tile, backgroundColor: brand.soft },
  line: { height: 16, borderRadius: 8, backgroundColor: brand.soft },
});
