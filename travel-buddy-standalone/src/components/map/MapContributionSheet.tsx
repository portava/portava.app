/**
 * MapContributionSheet — the §22 capture surface.
 *
 * Spec §22: "The map is also a low-friction capture surface. Contributions are
 * observations, not immediate truth."
 *
 * WHAT THIS SHEET IS FOR
 * ======================
 * One tap to answer one question about what is physically in front of the user
 * right now. The prompts offered come from `contributionPromptsFor`, so an
 * object can never be asked a question it cannot answer (a zone has no door; a
 * forecast has nothing to observe). The first applicable prompt is expanded on
 * open, which is what makes the common case — "how busy is it?" — a single tap.
 *
 * TWO THINGS IT REFUSES TO BE
 * ===========================
 * 1. A RATING. `CONTRIBUTION_FRAMING` sits above the options, unskippable, and
 *    every option is a state of the world rather than a judgement of it. A user
 *    who believes they are rating a place reports how they felt; §21 needs what
 *    they saw. There are no stars here and no free-text field.
 * 2. A WAY TO BUY CONFIDENCE. §22 and §37 both forbid it. The footer says so in
 *    words, and the payload built by `createContribution` has no reward, score
 *    or sponsorship field for a reward to travel in.
 *
 * THE EIGHTH PROMPT IS NOT A ROW, AND THAT IS §21
 * ===============================================
 * §22's eighth prompt is "Current photo/video". It is not listed beside the
 * other seven because it cannot be answered beside them: §21 orders
 *
 *     Observation -> Evidence -> Claim -> ...
 *
 * and `intel_evidence.observation_id` is NOT NULL, so a photo can only attach
 * to an observation that ALREADY EXISTS. A standalone photo asserts nothing and
 * the server refuses it with exactly that ruling. So the prompt is offered at
 * the only moment it is legal: immediately after an answer, as "add a photo to
 * this". One act for the contributor, two calls on the wire.
 *
 * WHY THIS SHEET DOES ITS OWN NETWORK
 * ===================================
 * Same reason `MeetHereSheet` does: a half-finished contribution is worse than
 * none, and the contributor must see it succeed or fail. An observation that
 * landed with a photo that did not is a real outcome of one tap, and the only
 * place it can honestly be said is here. `features/map/truth/contributionFlow`
 * owns the ordering and the words; this file renders them.
 *
 * `onSubmit` therefore no longer performs the submission — it is a NOTIFICATION
 * that a validated contribution was made (telemetry), fired for the observation
 * and for the media evidence alike. A caller must not submit it again.
 *
 * WHAT IT STILL DOES NOT DO
 * =========================
 * This sheet has no camera. It offers the photo/video step only when the caller
 * supplies `onRequestMedia`, and never fabricates an asset URI. Nor does it
 * upload: capture goes through the app's existing `services/media.uploadMedia`
 * (POST /api/media/upload), which strips EXIF/GPS — so no coordinate enters the
 * evidence path, and there is no second uploader here to drift from that one.
 *
 * Dark-mode first (§4).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Modal } from '../ui/Modal.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowRightLeft,
  Ban,
  CalendarClock,
  Camera,
  Clock,
  DoorOpen,
  Sparkles,
  Users,
  Check, ChevronDown, ChevronUp, CircleAlert, type LucideIcon,
} from 'lucide-react-native';
import { avatar, space } from '../../theme/tokens.ts';
import { brand } from '../../theme/brand.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { mapInk, mapLook } from './mapLook.ts';
import { MAP_SHEET_PAD, MapChoice, MapSheetButton, MapSheetGrip, MapSheetHeader, MapSheetMessage, mapSheet } from './MapSheetParts.tsx';
import {
  CONTRIBUTION_FRAMING,
  CONTRIBUTION_OPTIONS,
  CONTRIBUTION_PROMPT_LABELS,
  CONTRIBUTION_REWARD_NOTICE,
  MEDIA_LABELS,
  contributionPromptsFor,
  createContribution,
  type MapContribution,
  type MapContributionKind,
  type MediaKind,
} from '../../features/map/truth/liveTruth.ts';
import {
  attachMediaEvidence,
  beginMedia,
  beginObservation,
  settleMedia,
  settleObservation,
  submitObservation,
  type ContributionFlowState,
  type ContributionTransport,
  type MapMediaAsset,
} from '../../features/map/truth/contributionFlow.ts';
import { submitMapObservation } from '../../services/mapObservations.ts';
import { uploadMedia } from '../../services/media.ts';
import type { MapObject } from '../../types/mapObjects.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

const PROMPT_ICONS: Record<MapContributionKind, LucideIcon> = {
  crowd_level: Users,
  queue: Clock,
  entry_access: DoorOpen,
  vibe: Sparkles,
  event_status: CalendarClock,
  closure: Ban,
  crowd_direction: ArrowRightLeft,
  media: Camera,
};

/**
 * The two seams the §22 act runs on, both filled with services that already
 * exist elsewhere in the app.
 *
 * `upload` is `services/media.uploadMedia` — the SAME POST /api/media/upload
 * every other capture surface uses, which strips EXIF/GPS server-side. There is
 * deliberately no uploader in this file: a second one would be a second set of
 * rules about what leaves the device, and the one that strips location is the
 * one that must be used.
 */
const CONTRIBUTION_TRANSPORT: ContributionTransport = {
  // The contribution names its own subject, so the service's first two
  // arguments come from the payload rather than from a second source that could
  // disagree with it.
  submit: (contribution) =>
    submitMapObservation(contribution.objectId, contribution.objectKind, contribution),
  upload: (asset, kind) =>
    uploadMedia({
      uri: asset.uri,
      mimeType: asset.mimeType ?? null,
      fileSize: asset.fileSize ?? null,
      duration: asset.duration ?? null,
      type: kind === 'video' ? 'video' : 'image',
      // NOTE what is not passed: no width/height guess, and above all no
      // location of any kind. §22 evidence is an artifact, not a position.
    }),
  // No `validateOpts`: the default video ceiling (10s) is the right one for a
  // prompt that asks what a place looks like RIGHT NOW, and inventing a new
  // named surface for it would be a limit nobody had ruled on.
};

export interface MapContributionSheetProps {
  visible: boolean;
  /** The object being observed. */
  object: MapObject | null | undefined;
  onClose: () => void;
  /**
   * Notification that a validated §22 contribution was made — fired for the
   * observation and for the media evidence alike, before each is sent.
   *
   * It is NOT the submission seam. This sheet submits (see the header), so a
   * caller that also posted here would double-write one act.
   */
  onSubmit: (contribution: MapContribution) => void;
  /**
   * Supplied by a caller that can capture media. Resolves the picked asset, or
   * null when the contributor backs out of the picker.
   *
   * When absent the photo/video step is not offered at all, rather than offered
   * and then failing — this sheet has no camera and never fabricates an asset.
   */
  onRequestMedia?: (kind: MediaKind) => Promise<MapMediaAsset | null>;
  /** Injectable clock for deterministic `observedAt` in tests. */
  now?: Date | number;
}

export function MapContributionSheet({
  visible,
  object,
  onClose,
  onSubmit,
  onRequestMedia,
  now,
}: MapContributionSheetProps) {
  const insets = useSafeAreaInsets();

  const allPrompts = contributionPromptsFor(object);
  // The seven PROPOSITIONS. `media` is never a row: it is offered in the
  // confirmation step below, because §21 gives it nowhere else to stand.
  const prompts = allPrompts.filter((k) => k !== 'media');
  /** Whether this object can take a photo AND this caller can capture one. */
  const mediaOffered = onRequestMedia != null && allPrompts.includes('media');

  const [expanded, setExpanded] = useState<MapContributionKind | null>(null);
  /** Non-null once an answer has been given: the act is under way. */
  const [flow, setFlow] = useState<ContributionFlowState | null>(null);
  /** The answer being submitted, kept so a failed step 1 can be retried as-is. */
  const answerRef = useRef<{ kind: MapContributionKind; value: string } | null>(null);
  /** The asset type of the media leg, kept so a failed step 2 can be retried. */
  const mediaKindRef = useRef<MediaKind | null>(null);
  /** Guards against a second act starting while one is in flight. */
  const busyRef = useRef(false);
  /**
   * Which act any in-flight request belongs to.
   *
   * Closing and reopening the sheet starts a NEW act; a reply that arrives
   * after that must not repaint the new one with the old one's outcome — the
   * contributor would read "Report recorded" about a report they are still
   * composing.
   */
  const actRef = useRef(0);

  // Re-open on the first applicable prompt each time the sheet is shown for an
  // object, so the common answer stays one tap away (§22 "low-friction").
  useEffect(() => {
    if (!visible) return;
    setExpanded(prompts.length > 0 ? prompts[0] : null);
    setFlow(null);
    answerRef.current = null;
    mediaKindRef.current = null;
    busyRef.current = false;
    actRef.current += 1;
    // Keyed on the object, not the derived array, so re-renders don't collapse
    // a prompt the user just opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, object?.id]);

  /**
   * STEP 1 — the proposition.
   *
   * Runs on the first answer and on a retry of a FAILED first answer. It is the
   * only path that can create an observation, and it is unreachable once one
   * exists (`flow.retry` is never `'observation'` after `settleObservation`
   * succeeded), so a retry of the photo cannot loop back into a second report.
   */
  const runObservation = useCallback(
    async (kind: MapContributionKind, value: string) => {
      if (!object || busyRef.current) return;
      const contribution = createContribution(object, kind, value, { now });
      // Null means the §22 rules rejected it — never submit junk.
      if (!contribution) return;

      const act = actRef.current;
      busyRef.current = true;
      answerRef.current = { kind, value };
      setFlow(beginObservation(kind, value));
      onSubmit(contribution);

      const outcome = await submitObservation(contribution, CONTRIBUTION_TRANSPORT);
      if (actRef.current !== act) return;
      busyRef.current = false;
      setFlow((prev) => settleObservation(prev ?? beginObservation(kind, value), outcome));
    },
    [object, now, onSubmit],
  );

  /**
   * STEP 2 — the evidence.
   *
   * Takes the observation id step 1 returned. There is no branch here that can
   * submit an observation, which is what makes "retry the photo" incapable of
   * duplicating one.
   */
  const runMedia = useCallback(
    async (mediaKind: MediaKind) => {
      const observationId = flow?.observationId;
      if (!object || !onRequestMedia || !observationId || busyRef.current) return;

      const act = actRef.current;
      mediaKindRef.current = mediaKind;
      busyRef.current = true;
      // The picker runs first and outside the flow's busy phase in spirit, but
      // the lock is held across it so a second tap cannot start a parallel act.
      const asset = await onRequestMedia(mediaKind).catch(() => null);
      if (actRef.current !== act) return;
      // Only announce the attach once there is something to attach: backing out
      // of the picker is not an attempt that failed.
      if (asset) setFlow((prev) => (prev ? beginMedia(prev, mediaKind) : prev));

      const outcome = await attachMediaEvidence(
        { object, observationId, mediaKind, asset, now },
        {
          ...CONTRIBUTION_TRANSPORT,
          // The media contribution is a validated §22 payload too, so the
          // caller hears about it on the same seam as the observation.
          submit: (c) => {
            onSubmit(c);
            return CONTRIBUTION_TRANSPORT.submit(c);
          },
        },
      );
      if (actRef.current !== act) return;
      busyRef.current = false;
      setFlow((prev) => (prev ? settleMedia(prev, outcome, mediaKind) : prev));
    },
    [object, onRequestMedia, flow?.observationId, now, onSubmit],
  );

  const handleOption = (kind: MapContributionKind, value: string) => {
    if (!object) return;
    if (!mediaOffered) {
      // Nothing further to offer, so the sheet keeps its one-tap shape: build,
      // notify, submit, close. Unchanged behaviour for objects that cannot take
      // a photo at all.
      const contribution = createContribution(object, kind, value, { now });
      if (!contribution) return;
      onSubmit(contribution);
      void CONTRIBUTION_TRANSPORT.submit(contribution);
      onClose();
      return;
    }
    void runObservation(kind, value);
  };

  const handleRetry = () => {
    if (!flow) return;
    if (flow.retry === 'observation' && answerRef.current) {
      void runObservation(answerRef.current.kind, answerRef.current.value);
      return;
    }
    // The ONLY other retry. It re-runs upload + attach against the observation
    // that is already stored; step 1 is not re-entered.
    if (flow.retry === 'media' && mediaKindRef.current) {
      void runMedia(mediaKindRef.current);
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable
        style={mapSheet.scrim}
        onPress={onClose} onAccessibilityTap={onClose}
        accessibilityLabel="Dismiss"
        accessibilityRole="button"
      />

      <View style={s.foot} pointerEvents="box-none">
      <View style={[mapSheet.page, s.sheet, { paddingBottom: insets.bottom + space.md }]}>
        <MapSheetGrip />
        <MapSheetHeader title="Report what you see" subtitle={object?.title} onClose={onClose} />

        {/* §22 framing — an observation, not a rating. Never conditional. */}
        <Text style={s.framing}>{CONTRIBUTION_FRAMING}</Text>

        {/* §22's eighth prompt, announced where it belongs. A photo supports a
            report; it is not a report. Saying so up front is the difference
            between an order the contributor understands and a refusal they
            walk into. */}
        {!flow && mediaOffered && prompts.length > 0 ? (
          <Text style={s.framing}>Answer one of these, then you can add a photo to it.</Text>
        ) : null}

        {flow ? (
          /* ── The act, once an answer has been given ──────────────────────
             One act to the contributor, two calls on the wire. Every state is
             stated plainly, including the half-landed one: an observation that
             was recorded with a photo that was not. */
          <View style={s.act} testID="map-contribution-act">
            <View style={[mapSheet.group, s.answerCard]}>
              <Text style={mapSheet.text}>You reported</Text>
              <Text style={s.answerText}>{flow.answer}</Text>
            </View>

            <View style={s.statusRow}>
              <View style={[s.statusSign, !flow.busy && !flow.retry && s.statusSignDone]}>
                {flow.busy ? <ActivityIndicator size="small" color={mapInk.words} />
                  : flow.retry ? <CircleAlert size={20} color={mapInk.accent} strokeWidth={2.4} />
                    : <Check size={20} color={brand.ink} strokeWidth={3} />}
              </View>
              <View style={s.statusWords}>
                <Text style={s.statusText} testID="map-contribution-status">
                  {flow.status}
                </Text>
                {flow.detail ? (
                  <Text style={mapSheet.text} testID="map-contribution-detail">
                    {flow.detail}
                  </Text>
                ) : null}
              </View>
            </View>

            {/* §21's eighth prompt, at the only point it is legal: the
                observation it would support now exists. */}
            {mediaOffered && flow.observationId && !flow.busy && flow.retry !== 'media' ? (
              <View style={s.mediaRow}>
                {CONTRIBUTION_OPTIONS.media.map((option) => {
                  const noun = MEDIA_LABELS[option.value as MediaKind].toLowerCase();
                  return (
                    <MapSheetButton
                      key={option.value}
                      tone="light"
                      style={s.actBtn}
                      icon={Camera}
                      label={`Add a ${noun}`}
                      onPress={() => void runMedia(option.value as MediaKind)}
                      accessibilityLabel={`Add a ${noun} to this report`}
                    />
                  );
                })}
              </View>
            ) : null}

            <View style={s.mediaRow}>
              {flow.retry && !flow.busy ? (
                <MapSheetButton
                  style={s.actBtn}
                  onPress={handleRetry}
                  label={flow.retry === 'media' ? 'Try attaching it again' : 'Try again'}
                />
              ) : null}
              <MapSheetButton
                style={s.actBtn}
                tone={flow.retry ? 'quiet' : 'main'}
                label="Done"
                onPress={onClose}
                disabled={flow.busy}
                accessibilityState={{ disabled: flow.busy }}
              />
            </View>
          </View>
        ) : prompts.length === 0 ? (
          <MapSheetMessage
            style={s.empty}
            icon={Sparkles}
            title="There is nothing to report about this on the map."
          />
        ) : (
          <ScrollView
            style={s.list}
            contentContainerStyle={s.listContent}
            showsVerticalScrollIndicator={false}
          >
            {prompts.map((kind) => {
              const Icon = PROMPT_ICONS[kind];
              const open = expanded === kind;
              const Chevron = open ? ChevronUp : ChevronDown;
              return (
                <View key={kind} style={mapSheet.group}>
                  <Pressable
                    style={({ pressed }) => [s.promptHeader, pressed && mapLook.pressed]}
                    onPress={() => setExpanded(open ? null : kind)}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: open }} {...webState({ expanded: open })}
                    accessibilityLabel={CONTRIBUTION_PROMPT_LABELS[kind]}
                  >
                    <View style={s.promptSign}><Icon size={19} color={mapInk.words} strokeWidth={2.3} /></View>
                    <Text style={s.promptLabel}>
                      {CONTRIBUTION_PROMPT_LABELS[kind]}
                    </Text>
                    <Chevron size={20} color={mapInk.quiet} strokeWidth={2.4} />
                  </Pressable>

                  {open && (
                    <View style={s.optionWrap}>
                      {CONTRIBUTION_OPTIONS[kind].map((option) => (
                        <MapChoice
                          key={option.value}
                          label={option.label}
                          chosen={false}
                          onPress={() => handleOption(kind, option.value)}
                          accessibilityLabel={`${CONTRIBUTION_PROMPT_LABELS[kind]} ${option.label}`}
                          accessibilityState={{}}
                          style={s.option}
                        />
                      ))}
                    </View>
                  )}
                </View>
              );
            })}
          </ScrollView>
        )}

        {/* §22 / §37 — participation is rewarded; certainty is not for sale. */}
        <Text style={s.rewardNotice}>{CONTRIBUTION_REWARD_NOTICE}</Text>
      </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  foot: { flex: 1, justifyContent: 'flex-end' },
  sheet: { maxHeight: '90%' },
  framing: { ...mapSheet.text, paddingHorizontal: MAP_SHEET_PAD, paddingBottom: 6 },
  list: { flexGrow: 0, marginTop: 8 },
  listContent: { paddingHorizontal: MAP_SHEET_PAD, gap: 8, paddingBottom: 16 },
  promptHeader: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 64, paddingHorizontal: 14, paddingVertical: 10 },
  promptSign: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, backgroundColor: mapChrome.surfaceInset, alignItems: 'center', justifyContent: 'center' },
  promptLabel: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: mapInk.words, flex: 1 },
  optionWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 14, paddingBottom: 16, paddingTop: 2 },
  option: { backgroundColor: mapChrome.surfaceInset, borderWidth: 1, borderColor: '#5F6872' },

  // ── The act (post-answer) ───────────────────────────────────────────────────
  act: { paddingHorizontal: MAP_SHEET_PAD, paddingTop: 8, paddingBottom: 18, gap: 18 },
  answerCard: { paddingHorizontal: 18, paddingVertical: 15 },
  answerText: { fontSize: 21, lineHeight: 26, fontWeight: '800', letterSpacing: -0.7, color: mapInk.words, marginTop: 1 },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 13 },
  statusSign: { width: avatar.s40, height: avatar.s40, borderRadius: avatar.s40 / 2, backgroundColor: mapChrome.surfaceInset, alignItems: 'center', justifyContent: 'center' },
  statusSignDone: { backgroundColor: mapInk.words },
  statusWords: { flex: 1, gap: 2 },
  statusText: { ...mapSheet.strong, fontSize: 17, lineHeight: 22 },
  mediaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  actBtn: { flexGrow: 1, flexBasis: 130 },
  empty: { paddingHorizontal: MAP_SHEET_PAD, paddingTop: 12, paddingBottom: 24 },
  rewardNotice: {
    ...mapSheet.small,
    marginHorizontal: MAP_SHEET_PAD,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: mapChrome.hairlineStrong,
  },
});
