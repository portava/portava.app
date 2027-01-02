/**
 * MediaContributionSheet — the composer of a §4 Media Contribution (spec §40
 * `MediaContributionSheet.tsx`; census-media §19: MD316).
 *
 * The contributor states, before anything is sent:
 *   • WHAT their perspective shows — the category the §12 perspective grouping
 *     really buckets by, and — only while media_perspective_vantage_enabled (census-media §36) — the §12 group within it that the server stores;
 *   • WHO may see it — public or only them (§33);
 *   • HOW PRECISELY the place is shown — the place, the city only, only after
 *     they leave (§34 delayed publishing), or no location at all.
 * Every choice maps to a field of the existing post write; nothing here is a
 * control that goes nowhere. The media itself is shown as picked, and the
 * send button is disabled until there is something to send.
 */
import React from 'react';
import { View, Text, TextInput, Pressable, StyleSheet, ActivityIndicator, useWindowDimensions } from 'react-native';
import { ArrowRight, Check, Film, Globe, ImagePlus, Images, Lock, type LucideIcon } from 'lucide-react-native'; import { FormScrollView } from '../../../components/ui/FormScrollView.tsx';
import { color, radius } from '../../../theme/tokens.ts';
import { brand, corner, displayText, voice } from '../../../theme/brand.ts';
import { TiltHeading } from '../../../components/ui/TiltHeading.tsx';
import { CachedImage } from '../../../components/CachedImage.tsx';
import { COLUMN, EDGE, PartHead, WorldChip, kit, nameSize, useRoom } from './worldKit.tsx';
import {
  CONTRIBUTION_CATEGORIES,
  PRECISION_LABELS, contributionPrecisions, contributionVantages,
  type ContributionAction,
  type ContributionDraft,
  type ContributionPrecision,
} from '../state/mediaContribution.ts'; import { webState } from '../../../lib/spokenOnWeb.ts';

export interface MediaContributionSheetProps {
  placeName: string;
  draft: ContributionDraft;
  dispatch: (a: ContributionAction) => void;
  onPickMedia: () => void;
  onSubmit: () => void;
  /** Why the draft cannot be sent yet, or null. */
  blocker: string | null;
  /** What went wrong with the last try, said beside the button that tries again. */
  failed?: string | null;
  busy: boolean; /** §34 "Neighbourhood only" (census-media §36): offered only while the server accepts it. Default false — the four choices the sheet always offered. */ neighborhoodOffered?: boolean; /** §12 vantages (census-media §36): offered only while the server accepts them. Default false. */ vantageOffered?: boolean;
}

const precisionsFor = (neighborhoodOffered: boolean): ContributionPrecision[] => contributionPrecisions({ neighborhoodOffered }); // §34 "Neighbourhood only" is offered only while the server accepts it (census-media §36)

export function MediaContributionSheet({
  placeName,
  draft,
  dispatch,
  onPickMedia,
  onSubmit,
  blocker, failed = null,
  busy, neighborhoodOffered = false, vantageOffered = false,
}: MediaContributionSheetProps) {
  const [room, onLayout] = useRoom(COLUMN);
  const { fontScale } = useWindowDimensions();
  const vantages = contributionVantages(draft.category, { offered: vantageOffered });
  const isVideo = draft.media?.type === 'video' || !!draft.media?.mimeType?.startsWith('video/');
  const off = blocker != null || busy;
  return (
    <View style={styles.sheet} onLayout={onLayout}>
      <FormScrollView style={styles.list} contentContainerStyle={styles.content} testID="media-contribution-sheet" keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <Pressable
          style={({ pressed }) => [styles.mediaSlot, { minHeight: Math.round(Math.min(room, 520) * (draft.media ? 1.08 : 0.86)) }, pressed && kit.pressed]}
          onPress={onPickMedia}
          accessibilityRole="button"
          accessibilityLabel={draft.media ? 'Change photo or clip' : 'Add a photo or clip'}
          testID="media-contribution-pick"
        >
          {draft.media ? (
            <>
              {isVideo ? (
                <View style={styles.clip}><Film size={44} color={color.onInk} strokeWidth={2} /><Text style={styles.clipText}>Your clip is ready</Text></View>
              ) : (
                <CachedImage source={{ uri: draft.media.uri }} style={styles.preview} resizeMode="cover" fallbackBg={color.mute} />
              )}
              <View style={styles.change}><Images size={18} color={color.onInk} strokeWidth={2.3} /><Text style={styles.changeText}>Change</Text></View>
            </>
          ) : (
            <>
              <TiltHeading lead="Your" accent="view" size={Math.round(Math.min(96, room * 0.24) / Math.max(1, fontScale))} color={color.onInk} />
              <View style={styles.add}><ImagePlus size={20} color={color.ink} strokeWidth={2.4} /><Text style={styles.addText}>Add a photo or clip from here</Text></View>
            </>
          )}
        </Pressable>

        <View style={styles.head}>
          <Text style={[displayText(nameSize(`Add your view of ${placeName}`, room - 2 * EDGE, 38, 27, 3)), styles.title]} accessibilityRole="header">Add your view of {placeName}</Text>
          <Text style={kit.line}>A current photo or clip becomes a perspective of this place. Location data inside the file is removed on upload.</Text>
        </View>

        <TextInput
          testID="media-contribution-note"
          style={styles.note}
          value={draft.note}
          onChangeText={(note) => dispatch({ type: 'set_note', note })}
          placeholder="What's it like right now? (optional)" accessibilityLabel="What's it like right now? (optional)"
          placeholderTextColor={color.faint}
          multiline
          maxLength={280}
        />

        <View>
          <PartHead title="What does it show?" />
          <View style={styles.chips}>
            {CONTRIBUTION_CATEGORIES.map((c) => (
              <WorldChip
                key={c.key}
                title={c.label}
                selected={draft.category === c.key}
                testID={`media-contribution-category-${c.key}`}
                onPress={() => dispatch({ type: 'set_category', category: c.key })}
              />
            ))}
          </View>
        </View>

        {vantages.length > 0 ? (
          <View>
            <PartHead title="Where in the place?" />
            <View style={styles.chips}>
              {vantages.map((v) => (
                <WorldChip
                  key={v.key}
                  title={v.label}
                  selected={draft.vantage === v.key}
                  testID={`media-contribution-vantage-${v.key}`}
                  onPress={() => dispatch({ type: 'set_vantage', vantage: v.key })}
                />
              ))}
            </View>
          </View>
        ) : null}

        <View>
          <PartHead title="Who can see it?" />
          <View style={styles.pair}>
            <Audience icon={Globe} label="Everyone" active={draft.audience === 'public'} testID="media-contribution-audience-public" onPress={() => dispatch({ type: 'set_audience', audience: 'public' })} />
            <Audience icon={Lock} label="Only me" active={draft.audience === 'private'} testID="media-contribution-audience-private" onPress={() => dispatch({ type: 'set_audience', audience: 'private' })} />
          </View>
        </View>

        <View>
          <PartHead title="How precisely is the place shown?" style={styles.lastHead} />
          {precisionsFor(neighborhoodOffered).map((p) => (
            <Precision
              key={p}
              label={PRECISION_LABELS[p]}
              active={draft.precision === p}
              testID={`media-contribution-precision-${p}`}
              onPress={() => dispatch({ type: 'set_precision', precision: p })}
            />
          ))}
        </View>
      </FormScrollView>

      <View style={styles.foot}>
        {failed ? <Text style={styles.failed} accessibilityRole="alert" accessibilityLiveRegion="polite" testID="media-contribution-failed">{failed}</Text> : null}
        {blocker ? <Text style={styles.blocker}>{blocker}</Text> : null}
        <Pressable
          style={({ pressed }) => [styles.submit, blocker != null && styles.submitDisabled, pressed && kit.pressed]}
          disabled={off}
          onPress={onSubmit}
          accessibilityRole="button"
          accessibilityLabel="Share this perspective"
          accessibilityState={{ disabled: off, busy }}
          testID="media-contribution-submit"
        >
          {busy ? <ActivityIndicator color={color.ink} /> : <><Text style={[styles.submitText, off && styles.submitTextOff]}>Share this perspective</Text>{off ? null : <ArrowRight size={20} color={color.ink} strokeWidth={2.5} />}</>}
        </Pressable>
      </View>
    </View>
  );
}

interface ChoiceProps { label: string; active: boolean; onPress: () => void; testID?: string }

/** One of the two audiences. */
function Audience({ icon: Icon, label, active, onPress, testID }: ChoiceProps & { icon: LucideIcon }) {
  const ink = active ? color.ink : color.onInk;
  return (
    <Pressable testID={testID} style={({ pressed }) => [styles.audience, active && styles.chosen, pressed && kit.pressed]} onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: active }} {...webState({ selected: active })}>
      <Icon size={26} color={ink} strokeWidth={2.2} />
      <Text style={[styles.choiceText, { color: ink }]}>{label}</Text>
    </Pressable>
  );
}

/** One line of how precisely the place is shown. */
function Precision({ label, active, onPress, testID }: ChoiceProps) {
  const ink = active ? color.ink : color.onInk;
  return (
    <Pressable testID={testID} style={({ pressed }) => [styles.precision, active && styles.chosen, pressed && kit.pressed]} onPress={onPress} accessibilityRole="button" accessibilityState={{ selected: active }} {...webState({ selected: active })}>
      <Text style={[styles.choiceText, styles.precisionText, { color: ink }]}>{label}</Text>
      {active ? <Check size={24} color={ink} strokeWidth={2.8} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1, width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
  list: { flex: 1 },
  content: { gap: 32, paddingTop: 4, paddingBottom: 36 },
  mediaSlot: { marginHorizontal: 12, borderRadius: corner.card, backgroundColor: 'rgba(250,249,246,0.08)', overflow: 'hidden', padding: 24, justifyContent: 'space-between', alignItems: 'flex-start', gap: 20 },
  preview: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
  clip: { flex: 1, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center', gap: 10 },
  clipText: { ...voice.card, color: color.onInk },
  add: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 20, paddingVertical: 10, borderRadius: radius.pill, backgroundColor: color.onInk, maxWidth: '100%' },
  addText: { ...voice.button, color: color.ink, flexShrink: 1 },
  change: { minHeight: 46, marginTop: 'auto', marginLeft: -10, marginBottom: -10, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 17, borderRadius: radius.pill, backgroundColor: 'rgba(20,20,22,0.62)' },
  changeText: { ...voice.button, color: color.onInk },
  head: { paddingHorizontal: EDGE, gap: 8 },
  title: { color: color.onInk },
  note: { minHeight: 112, marginHorizontal: 12, color: color.onInk, fontSize: 21, lineHeight: 28, fontWeight: '600', letterSpacing: -0.5, padding: 20, borderRadius: corner.tile, backgroundColor: 'rgba(250,249,246,0.06)', textAlignVertical: 'top' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: EDGE },
  pair: { flexDirection: 'row', gap: 8, paddingHorizontal: EDGE },
  audience: { flex: 1, minHeight: 104, justifyContent: 'space-between', gap: 12, padding: 18, borderRadius: corner.tile, backgroundColor: 'rgba(250,249,246,0.08)' },
  chosen: { backgroundColor: color.onInk },
  choiceText: { ...voice.card },
  lastHead: { marginBottom: 6 },
  precision: { minHeight: 58, marginHorizontal: 8, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, borderRadius: 20 },
  precisionText: { flex: 1 },
  foot: { gap: 8, paddingHorizontal: 12, paddingTop: 12, paddingBottom: 12, backgroundColor: color.ink },
  failed: { color: color.warn, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, paddingHorizontal: 8 },
  blocker: { color: color.onInkMute, fontSize: 15, lineHeight: 20, fontWeight: '600', textAlign: 'center' },
  submit: { minHeight: 58, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, paddingHorizontal: 22, borderRadius: radius.pill, backgroundColor: brand.orange },
  submitDisabled: { backgroundColor: 'rgba(250,249,246,0.10)' },
  submitText: { ...voice.button, fontSize: 18, lineHeight: 23, color: color.ink },
  submitTextOff: { color: color.onInkMute },
});
