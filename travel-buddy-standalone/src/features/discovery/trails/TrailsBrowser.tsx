/**
 * Discovery Trails — browse and search (owner decision 2026-10-04: Trails are
 * a user-facing feature; `02_Trails.md` §1, `11` §3 action 1).
 *
 * A failed read is said, with Retry; it is never "no Trails". An empty answer
 * for a search is "No Trails match", and the person is offered to start one.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { KeyboardSafeView } from '../../../components/ui/KeyboardSafeView.tsx';
import { Inbox, MapPin, Plus, Route as RouteIcon, Search, SearchX, WifiOff } from 'lucide-react-native';

import { brand, corner, voice } from '../../../theme/brand.ts'; import { choice, FieldInput } from '../../../components/ui/formKit.tsx';
import { COLUMN, EDGE, PillButton, TicketCard, Words } from '../../../components/place/PhotoPage.tsx'; import { ShimmerBox } from '../../../components/ui/ShimmerBox.tsx';
import { Notice, onPhoto, TrailTile } from './look.tsx';
import { listTrails, listMyTrails, type Trail } from './trailsApi.ts';
import { reviewNote, isUnderReview } from './trailModel.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';
import type { ApiRead } from '../shared/discoveryApi.ts'; import { useFeatureFlags } from '../../../context/FeatureFlagsContext.tsx';

interface Props {
  initialDestination?: string | null;
  onOpen: (trailId: string) => void;
  onCreate: (destination: string | null) => void;
  onReviewSuggestions?: () => void;
  load?: typeof listTrails;
  loadMine?: typeof listMyTrails;
}

export function TrailsBrowser({ initialDestination = null, onOpen, onCreate, onReviewSuggestions, load = listTrails, loadMine = listMyTrails }: Props) {
  const [q, setQ] = useState(''); const creationOn = useFeatureFlags().isEnabled('trail_creation_enabled'); // lead ruling D-66: with trail_creation_enabled off (production, 2026-10-22) "Start a Trail" opened a form the server refuses (feature_disabled), so it is not offered
  const [destination, setDestination] = useState(initialDestination ?? '');
  const [read, setRead] = useState<ApiRead<Trail[]> | undefined>(undefined);
  // Lead ruling D-66: the person's own Trails under review are in no public list; they are shown here, to them.
  const [mine, setMine] = useState<ApiRead<Trail[]> | undefined>(undefined);
  useEffect(() => { let live = true; void loadMine().then((r) => { if (live) setMine(r); }).catch(() => { if (live) setMine({ state: 'unavailable', detail: 'Connection interrupted. Please try again.' }); }); return () => { live = false; }; }, [loadMine]);
  const reviewing = mine?.state === 'ok' ? mine.data.filter((t) => isUnderReview(t.review)) : [];

  const generation = useRef(0);
  const run = useCallback(async (query: string, dest: string) => {
    const request = ++generation.current;
    setRead(undefined);
    try {
      const answer = await load({ q: query.trim(), destination: dest.trim(), limit: 50 });
      if (request === generation.current) setRead(answer);
    } catch {
      if (request === generation.current) setRead({ state: 'unavailable', detail: 'Connection interrupted. Please try again.' });
    }
  }, [load]);

  useEffect(() => { void run('', initialDestination ?? ''); return () => { generation.current++; }; }, [run, initialDestination]);

  const go = () => { void run(q, destination); };
  const photos = read?.state === 'ok' ? onPhoto(read.data) : [];
  return (
    <KeyboardSafeView contentContainerStyle={s.page} scrollViewProps={{ testID: 'trails-browser' }}>
      <View>
        <FieldInput
          style={s.field} value={q} onChangeText={setQ} placeholder="Search Trails"
          returnKeyType="search" onSubmitEditing={go}
          accessibilityLabel="Search Trails" testID="trails-search"
        />
        <View style={s.inField} pointerEvents="none"><Search size={20} strokeWidth={2.3} color={brand.ink} /></View>
      </View>
      <View style={s.where}>
        <View style={s.grow}>
          <FieldInput
            style={s.field} value={destination} onChangeText={setDestination} placeholder="City (optional)"
            returnKeyType="search" onSubmitEditing={go}
            accessibilityLabel="City to browse Trails in" testID="trails-destination"
          />
          <View style={s.inField} pointerEvents="none"><MapPin size={20} strokeWidth={2.3} color={brand.ink} /></View>
        </View>
        <Pressable style={({ pressed }) => [s.go, pressed && choice.pressed]} onPress={go} accessibilityRole="button" testID="trails-search-go">
          <Text style={s.goText}>Search</Text>
        </Pressable>
      </View>

      {creationOn ? <View style={s.start}><PillButton tone="main" icon={Plus} label="Start a Trail" onPress={() => onCreate(destination.trim() || null)} testID="trails-create" /></View> : null}

      {mine?.state === 'unavailable' ? (
        <View style={s.start}><Words quiet testID="trails-mine-unavailable">Your Trails waiting for review couldn't be loaded. {errorCopy(mine.detail, '')}</Words></View>
      ) : reviewing.length > 0 ? (
        <View style={s.part} testID="trails-mine-review">
          <Text accessibilityRole="header" style={s.heading}>Your Trails under review</Text>
          {reviewing.map((trail) => (
            <TrailTile key={trail.id} trail={trail} photo={false} note={reviewNote(trail.review)} open="Open your Trail" onPress={() => onOpen(trail.id)} testID={`trail-mine-${trail.id}`} />
          ))}
        </View>
      ) : null}

      <View style={s.part}>
        {read === undefined ? (
          <View testID="trails-loading" accessible accessibilityRole="progressbar" accessibilityLabel="Loading Trails" style={s.waiting}>
            <ShimmerBox width="100%" height={290} borderRadius={corner.card} /><ShimmerBox width="100%" height={150} borderRadius={corner.card} />
          </View>
        ) : read.state === 'off' ? (
          <Notice icon={RouteIcon} testID="trails-off" text="Trails aren't available yet." />
        ) : read.state === 'unavailable' ? (
          <View testID="trails-unavailable">
            <Notice icon={WifiOff} text={`Trails couldn't be loaded. ${errorCopy(read.detail, '')}`.trim()} action={{ label: 'Try again', onPress: go, testID: 'trails-retry' }} />
          </View>
        ) : read.data.length === 0 ? (
          <Notice icon={q.trim() || destination.trim() ? SearchX : RouteIcon} testID="trails-empty" text={(q.trim() || destination.trim() ? 'No Trails match.' : 'No Trails yet.') + (creationOn ? ' You can start one.' : '')} />
        ) : read.data.map((trail, i) => (
          <TrailTile key={trail.id} trail={trail} photo={photos[i]} open="Open Trail" onPress={() => onOpen(trail.id)} testID={`trail-row-${trail.id}`} />
        ))}
      </View>

      {onReviewSuggestions ? <View style={s.part}><TicketCard icon={Inbox} title="Review suggestions for your content" testID="trails-review-suggestions" onPress={onReviewSuggestions} /></View> : null}
    </KeyboardSafeView>
  );
}

const s = StyleSheet.create({
  page: { width: '100%', maxWidth: COLUMN, alignSelf: 'center', paddingHorizontal: EDGE, paddingTop: 8, paddingBottom: 64 },
  grow: { flex: 1, minWidth: 0 },
  field: { paddingLeft: 46 },
  inField: { position: 'absolute', left: 16, top: 0, bottom: 0, justifyContent: 'center' },
  where: { flexDirection: 'row', gap: 10, marginTop: 10 },
  go: { minHeight: 54, borderRadius: 27, paddingHorizontal: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.ink },
  goText: { ...voice.button, color: brand.paper },
  start: { marginTop: 18, alignItems: 'flex-start' },
  part: { marginTop: 24, gap: 12 },
  heading: { ...voice.section, color: brand.ink, marginBottom: 4 },
  waiting: { gap: 12 },
});
