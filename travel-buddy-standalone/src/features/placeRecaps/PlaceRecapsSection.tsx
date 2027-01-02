/**
 * PlaceRecapsSection — your recaps of this place, on the place screen (HM-F19).
 *
 * `GET /places/:placeId/recaps` answers the CALLER'S OWN recaps here (not
 * removed), each with every version joined. Shown with the latest version's
 * title and the recap's status, published first; each opens /recaps/:id,
 * where review / publish / archive / restore live.
 *
 * Capability off (client flag, or the server's feature_disabled): nothing.
 * A failed read: an error with a retry. No recaps: nothing — there is nothing
 * of yours here, which is not a failure.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { router } from 'expo-router';
import { ChevronRight } from 'lucide-react-native';
import { brand } from '../../theme/brand.ts';
import { Section } from '../../components/place/PhotoPage.tsx';
import { listPlaceRecaps, type PlaceRecapListItem, type RecapStatus } from '../../services/placeRecaps.ts';

type State = { kind: 'idle' } | { kind: 'error' } | { kind: 'ready'; recaps: PlaceRecapListItem[] };

const STATUS_LABEL: Record<RecapStatus, string> = {
  draft: 'Draft', reviewed: 'Reviewed', published: 'Published', archived: 'Archived', removed: 'Removed', restored: 'Restored',
};
const STATUS_ORDER: Record<RecapStatus, number> = { published: 0, restored: 1, reviewed: 2, draft: 3, archived: 4, removed: 5 };

function latestTitle(r: PlaceRecapListItem): string {
  const versions = [...(r.live_place_recap_versions ?? [])].sort((a, b) => b.version_number - a.version_number);
  return versions[0]?.title || 'Untitled recap';
}

export function PlaceRecapsSection({ placeId, enabled }: { placeId: string; enabled: boolean }) {
  const [state, setState] = useState<State>({ kind: 'idle' });

  const load = useCallback(async () => {
    if (!enabled) return;
    setState({ kind: 'idle' });
    const res = await listPlaceRecaps(placeId);
    if (res.error === null) setState({ kind: 'ready', recaps: res.data });
    else if (res.error === 'disabled' || res.error === 'unavailable') setState({ kind: 'ready', recaps: [] });
    else setState({ kind: 'error' });
  }, [placeId, enabled]);

  useEffect(() => { void load(); }, [load]);

  if (!enabled) return null;
  if (state.kind === 'error') {
    return (
      <Section title="Your recaps here" testID="place-recaps-error">
        <Text style={s.body}>Your recaps could not be loaded.</Text>
        <Pressable onPress={load} accessibilityRole="button" testID="place-recaps-retry" style={({ pressed }) => [s.again, pressed && s.pressed]}><Text style={s.name}>Try again</Text></Pressable>
      </Section>
    );
  }
  if (state.kind !== 'ready' || state.recaps.length === 0) return null;
  const recaps = [...state.recaps].sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || b.created_at.localeCompare(a.created_at));
  return (
    <Section title="Your recaps here" testID="place-recaps">
      {recaps.map((r) => (
        <Pressable key={r.id} style={({ pressed }) => [s.row, pressed && s.pressed]} onPress={() => router.push(`/recaps/${r.id}` as never)} accessibilityRole="button" testID={`place-recap-${r.id}`}>
          <Text style={[s.name, s.flex]} numberOfLines={2}>{latestTitle(r)}</Text>
          <Text style={[s.state, r.status === 'published' && s.stateLive]}>{STATUS_LABEL[r.status] ?? r.status}</Text>
          <ChevronRight size={20} strokeWidth={2.2} color={brand.secondary} />
        </Pressable>
      ))}
    </Section>
  );
}

const s = StyleSheet.create({
  body: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingVertical: 10 },
  name: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  state: { fontSize: 14, lineHeight: 19, color: brand.secondary },
  stateLive: { color: brand.ink, fontWeight: '700' },
  again: { alignSelf: 'flex-start', minHeight: 46, justifyContent: 'center', borderRadius: 23, paddingHorizontal: 20, backgroundColor: brand.soft, marginTop: 12 },
  pressed: { opacity: 0.8 },
});
