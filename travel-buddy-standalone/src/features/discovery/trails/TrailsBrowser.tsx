/**
 * Discovery Trails — browse and search (owner decision 2026-10-04: Trails are
 * a user-facing feature; `02_Trails.md` §1, `11` §3 action 1).
 *
 * A failed read is said, with Retry; it is never "no Trails". An empty answer
 * for a search is "No Trails match", and the person is offered to start one.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, Pressable, ActivityIndicator } from 'react-native';
import { KeyboardSafeView } from '../../../components/ui/KeyboardSafeView.tsx';
import { Route as RouteIcon } from 'lucide-react-native';

import { color, space } from '../../../theme/tokens.ts';
import { ds } from '../shared/discoveryStyles.ts';
import { listTrails, listMyTrails, type Trail } from './trailsApi.ts';
import { lifecycleNote, reviewNote, isUnderReview } from './trailModel.ts';
import type { ApiRead } from '../shared/discoveryApi.ts'; import { useFeatureFlags } from '../../../context/FeatureFlagsContext.tsx'; import { tr } from '../../../i18n/index.ts'; import { failureDetail } from '../../../lib/failureWords.ts';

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
  useEffect(() => { let live = true; void loadMine().then((r) => { if (live) setMine(r); }).catch(() => { if (live) setMine({ state: 'unavailable', detail: tr('gems.connectionInterruptedPleaseTryAgain') }); }); return () => { live = false; }; }, [loadMine]);
  const reviewing = mine?.state === 'ok' ? mine.data.filter((t) => isUnderReview(t.review)) : [];

  const generation = useRef(0);
  const run = useCallback(async (query: string, dest: string) => {
    const request = ++generation.current;
    setRead(undefined);
    try {
      const answer = await load({ q: query.trim(), destination: dest.trim(), limit: 50 });
      if (request === generation.current) setRead(answer);
    } catch {
      if (request === generation.current) setRead({ state: 'unavailable', detail: tr('gems.connectionInterruptedPleaseTryAgain') });
    }
  }, [load]);

  useEffect(() => { void run('', initialDestination ?? ''); return () => { generation.current++; }; }, [run, initialDestination]);

  return (
    <KeyboardSafeView scrollViewProps={{ testID: 'trails-browser' }}>
      <TextInput
        style={ds.input} value={q} onChangeText={setQ} placeholder={tr('gems.searchTrails')}
        returnKeyType="search" onSubmitEditing={() => { void run(q, destination); }}
        accessibilityLabel={tr('gems.searchTrails')} testID="trails-search"
      />
      <TextInput
        style={ds.input} value={destination} onChangeText={setDestination} placeholder={tr('gems.cityOptional')}
        returnKeyType="search" onSubmitEditing={() => { void run(q, destination); }}
        accessibilityLabel={tr('gems.cityBrowseTrails')} testID="trails-destination"
      />
      <View style={ds.chips}>
        <Pressable style={ds.ghost} onPress={() => { void run(q, destination); }} accessibilityRole="button" testID="trails-search-go">
          <Text style={ds.ghostText}>{tr('common.search')}</Text>
        </Pressable>
        {creationOn ? <Pressable style={ds.ghost} onPress={() => onCreate(destination.trim() || null)} accessibilityRole="button" testID="trails-create">
          <Text style={ds.ghostText}>{tr('gems.startATrail')}</Text>
        </Pressable> : null}
      </View>

      {onReviewSuggestions ? <Pressable style={ds.button} accessibilityRole="button" testID="trails-review-suggestions" onPress={onReviewSuggestions}>
        <Text style={ds.buttonText}>{tr('gems.reviewSuggestionsContent')}</Text>
      </Pressable> : null}

      {mine?.state === 'unavailable' ? (
        <Text style={ds.notice} testID="trails-mine-unavailable">{tr('gems.yourTrailsWaitingReviewCouldntLoaded', { detail: failureDetail(mine.detail) })}</Text>
      ) : reviewing.length > 0 ? (
        <View style={ds.card} testID="trails-mine-review">
          <Text style={ds.heading}>{tr('gems.yourTrailsUnderReview')}</Text>
          {reviewing.map((trail, i) => (
            <Pressable
              key={trail.id} style={[ds.row, i > 0 && ds.rowDivider]} onPress={() => onOpen(trail.id)}
              accessibilityRole="button" accessibilityLabel={tr('gems.openYourTrail', { title: trail.title })} testID={`trail-mine-${trail.id}`}
            >
              <RouteIcon size={18} color={color.mute} />
              <View style={{ flex: 1 }}>
                <Text style={ds.title}>{trail.title}</Text>
                <Text style={trail.review?.state === 'rejected' ? ds.warn : ds.detail}>{reviewNote(trail.review)}</Text>
              </View>
            </Pressable>
          ))}
        </View>
      ) : null}

      {read === undefined ? (
        <ActivityIndicator style={{ margin: space.xl }} color={color.signal} testID="trails-loading" />
      ) : read.state === 'off' ? (
        <Text style={ds.notice} testID="trails-off">{tr('gems.trailsArentAvailableYet')}</Text>
      ) : read.state === 'unavailable' ? (
        <View testID="trails-unavailable">
          <Text style={ds.notice}>{tr('gems.trailsCouldntBeLoaded', { detail: failureDetail(read.detail) })}</Text>
          <Pressable onPress={() => { void run(q, destination); }} accessibilityRole="button" testID="trails-retry">
            <Text style={[ds.link, { textAlign: 'center' }]}>{tr('common.tryAgain')}</Text>
          </Pressable>
        </View>
      ) : read.data.length === 0 ? (
        <Text style={ds.notice} testID="trails-empty">
          {[tr(q.trim() || destination.trim() ? 'gems.noTrailsMatch' : 'gems.noTrailsYet'), creationOn && tr('gems.youCanStartOne')].filter(Boolean).join(' ')}
        </Text>
      ) : (
        <View style={ds.card}>
          {read.data.map((trail, i) => (
            <Pressable
              key={trail.id} style={[ds.row, i > 0 && ds.rowDivider]} onPress={() => onOpen(trail.id)}
              accessibilityRole="button" accessibilityLabel={tr('gems.openTrail', { title: trail.title })} testID={`trail-row-${trail.id}`}
            >
              <RouteIcon size={18} color={color.deep} />
              <View style={{ flex: 1 }}>
                <Text style={ds.title}>{trail.title}</Text>
                {trail.destination ? <Text style={ds.detail}>{trail.destination}</Text> : null}
                {trail.description ? <Text style={ds.detail} numberOfLines={2}>{trail.description}</Text> : null}
                {lifecycleNote(trail.lifecycle) ? <Text style={ds.detail}>{lifecycleNote(trail.lifecycle)}</Text> : null}
              </View>
            </Pressable>
          ))}
        </View>
      )}
    </KeyboardSafeView>
  );
}
