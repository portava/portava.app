import React, { useState, useRef, useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  AccessibilityInfo, View, Text, TextInput, Pressable, StyleSheet,
  Platform, ScrollView, RefreshControl,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse'; import { useBottomInset, useKeyboardVisible } from '../../src/hooks/useBottomInset.ts'; import { useIsDesktop } from '../../src/hooks/useBreakpoint.ts';
import { ArrowLeft, ArrowUp, Check, Plane, MessageCircle, Map, PlusCircle, RotateCcw, Wand2, type LucideIcon } from 'lucide-react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import {
  postCompassFrontloadEvent, postCompassAskStream,
  confirmCompassProposal, declineCompassProposal,
} from '../../src/services/compass';
import { currentSocialVersion, useSocialVersion } from '../../src/hooks/useSocialVersion.ts';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { passportDispatch, reviewPassportPlan, takePassportPlan, type PassportPlan } from '../../src/features/passport/passportPlanHandoff.ts';
import { sensingZoneHint } from '../../src/services/sensing/sensingZoneHint';
import { currentDiscoveryScope, isCurrentDiscoveryScope, onDiscoveryScopeChange, type DiscoveryScope } from '../../src/services/discoveryViewerScope';
import type { CompassAskResponse, CompassHomeResponse, CompassPendingProposal, CompassUiPlace } from '../../src/services/compass';
import { CompassChatBlocks, usePlaceNavigation } from '../../src/components/compass/CompassChatBlocks'; import { solePlaceCard, soleEventCard } from '../../src/lib/compassActionTarget.ts'; import { shownBlocks } from '../../src/lib/compassShownBlocks.ts'; import { choicesSent, hiddenNow, useHiddenChoices, type HiddenSets } from '../../src/services/hiddenChoices.ts';
import { AppHeader } from '../../src/components/ui/AppHeader';
import { LayoverModeSheet } from '../../src/components/layover/LayoverModeSheet';
import { usePlanPicker } from '../../src/components/PlanPickerController';
import { CompassHome } from '../../src/components/compass/CompassHome';
import { CompassLive } from '../../src/components/compass/CompassLive';
import { CompassHero } from '../../src/components/compass/CompassHero';
import { EDGE, Pill, ReplyMark } from '../../src/components/compass/compassLook';
import { useHeroClock } from '../../src/components/trips/PageHero';
import { PhotoButton } from '../../src/components/place/PhotoPage';
import { FrontStatusBar } from '../../src/components/ui/FrontStatusBar';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox';
import { boxShowsFocus } from '../../src/components/ui/SheetParts';
import { TicketTear } from '../../src/components/ui/Ticket';
import { brand, corner, voice } from '../../src/theme/brand';
import { useLocationContext } from '../../src/context/LocationContext';
import { useAiWritingAssist } from '../../src/hooks/useAiWritingAssist.ts'; import { useFeatureFlags } from '../../src/context/FeatureFlagsContext.tsx'; import { useRentABuddyFlag } from '../../src/hooks/useRentABuddyFlag';
import {
  CompassStarters,
  AiWritingAssist,
  startersFromSuggestions,
  COMPASS_FIELD_IDS,
} from '../../src/platform/input-assistance';
import { useInputAssistance } from '../../src/platform/input-assistance/hooks/useInputAssistance.ts';
import { avatar } from '../../src/theme/tokens'; import { errorCopy } from '../../src/lib/errorCopy.ts'; import { webState } from '../../src/lib/spokenOnWeb.ts';

type ChatEntry =
  | { kind: 'user';    id: string; text: string }
  | { kind: 'ai_text'; id: string; text: string }
  | { kind: 'rec';     id: string; rec: CompassAskResponse; /** What was hidden when it was asked. */ hiddenThen: HiddenSets }
  | { kind: 'typing';  id: string }
  // Failed request (timeout, network, server error) — always offers a retry
  // of the exact prompt that failed, so a slow or stalled reply never leaves
  // the user stuck with no next step.
  | { kind: 'ai_error'; id: string; text: string; prompt: string; mediaId?: string; plan?: PassportPlan }
  // Live-streaming assistant reply — replaced by a 'rec' entry on finalize.
  | { kind: 'stream';  id: string; text: string };

type CompassHandoff = { prompt: string; mediaId?: string; owner: DiscoveryScope; passportPlan?: string; plan?: PassportPlan };
const scopeEpoch = () => currentDiscoveryScope().epoch;

export default function AiChat() {
  const epoch = useSyncExternalStore(onDiscoveryScopeChange, scopeEpoch, scopeEpoch);
  const scope = usePrivateSurfaceKey();
  const { prefillMessage, mediaId, passportPlan } = useLocalSearchParams<{ prefillMessage?: string; mediaId?: string; passportPlan?: string }>();
  const handoff = useMemo<CompassHandoff | null>(() => (
    passportPlan !== undefined ? { passportPlan: typeof passportPlan === 'string' ? passportPlan : '', prompt: '', owner: currentDiscoveryScope() } :
    typeof prefillMessage === 'string' && prefillMessage.trim()
      ? { prompt: prefillMessage, mediaId: typeof mediaId === 'string' ? mediaId : undefined, owner: currentDiscoveryScope() }
      : null
  ), [prefillMessage, mediaId, passportPlan]);
  return <CompassConversation key={scope + ':' + epoch} handoff={handoff} />;
}

function CompassConversation({ handoff }: { handoff: CompassHandoff | null }) {
  const router = useRouter();
  const [selectedArea, setSelectedArea] = useState<{ zone: string; owner: DiscoveryScope } | null>(null);
  const area = sensingZoneHint();
  const areaSelected = Boolean(selectedArea && selectedArea.zone === area && isCurrentDiscoveryScope(selectedArea.owner));
  const planPicker = usePlanPicker(); const openPlace = usePlaceNavigation();
  // Pre-seed Compass with the user's resolved city (GPS → last-known → home)
  // so it never has to ask "where are you right now?" when the app already
  // knows — mirrors the "Using home city" notice shown on Discovery.
  const { resolvedLocation } = useLocationContext();
  const currentCity = resolvedLocation.place.city ?? undefined;
  const social = useSocialVersion();
  const [history, setEntries] = useState<Array<ChatEntry & { passportScope?: number }>>([]);
  const entries = history.filter(e => e.passportScope == null || e.passportScope === social);
  const [inField, setInField]       = useState(false);
  const [input, setInput]           = useState(''); const hidden = useHiddenChoices();
  const [loading, setLoading]       = useState(false);
  const [checkingPlan, setCheckingPlan] = useState(false);
  const [layoverOpen, setLayoverOpen] = useState(false);
  // The greeting of the home and the question above it go by one clock, the server's.
  const [timeOfDay, setTimeOfDay] = useState<CompassHomeResponse['timeOfDay']>();
  // Phase 7 (§22/§56): opt-in AI continuation for the compass prompt. Until the
  // user taps "Improve with AI" nothing is requested; the deterministic starters
  // below are shown without any opt-in and are unaffected by the AI flag.
  const [aiOptIn, setAiOptIn]       = useState(false); const aiWritingOn = useFeatureFlags().isEnabled('compass_ai_writing_enabled'); // no "Improve with AI" while the server's AI-writing flag is off — it could only ever answer nothing
  const promptAssist = useAiWritingAssist({
    context: 'compass_prompt',
    fieldId: COMPASS_FIELD_IDS.compassPrompt,
    text: input,
    optedIn: aiOptIn,
    city: currentCity ?? null,
    sessionContext: { surface: 'compass' },
  });
  // census-compass CG-01: the starters are the SHARED LAYER's, served by the
  // gateway at zero characters (the field's policy has minChars 0), never a
  // list this screen keeps. Requested only while the empty-field assist bar is
  // showing; the adapter turns the served rows into chips.
  const showStarters = input.trim() === '' && entries.length > 0;
  const starterAssist = useInputAssistance({
    context: 'compass_prompt',
    fieldId: COMPASS_FIELD_IDS.compassPrompt,
    text: '',
    city: currentCity ?? null,
    sessionContext: { surface: 'compass' },
    enabled: showStarters,
  });
  const mounted = useRef(true);
  React.useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const scroll = useRef<ScrollView>(null);
  const navScrollHandler = useNavBarScrollHandler();
  // The row for the question stands above the floating tab bar (the shared room for lists, without their 20 points of air).
  // With the keyboard open that room must go: an iPhone counts it into the room for the keyboard (`offset`), so nothing jumps.
  const underBar = useBottomInset() - 20, barRoom = useIsDesktop() ? 0 : underBar, typing = useKeyboardVisible();

  // Auto-follow the newest text while a reply streams. Pauses when the user
  // scrolls up mid-stream; resumes once they return near the bottom.
  const followBottom = useRef(true);
  const streamingRef = useRef(false);
  // Follow-ups can refer back to the permitted facts. Retire their thread
  // with the relationship while keeping unrelated questions and the draft.
  const thread = useRef<{ id?: string; passportScope?: number }>({});
  React.useLayoutEffect(() => {
    if (thread.current.passportScope != null && thread.current.passportScope !== social) thread.current = {};
    setEntries(prev => prev.some(e => e.passportScope != null && e.passportScope !== social)
      ? prev.filter(e => e.passportScope == null || e.passportScope === social) : prev);
  }, [social]);

  // Pull-to-refresh — always available. On the empty chat it refreshes the
  // Compass Home surface; mid-conversation it re-syncs the live-session
  // surface (deliberate semantics: the chat transcript is local and is never
  // re-run on a pull). The spinner is cleared by whichever surface owns the
  // refresh for the current state.
  const [refreshing, setRefreshing]     = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const onPullRefresh = useCallback(() => {
    setRefreshing(true);
    setRefreshNonce((n) => n + 1);
  }, []);

  const inFront = useRef(true), [spoken, setSpoken] = useState('');
  useFocusEffect(useCallback(() => {
    inFront.current = true;
    postCompassFrontloadEvent({ eventType: 'navigation', screen: 'ai_chat' }).catch(() => {});
    return () => { inFront.current = false; };
  }, []));
  /**
   * An answer is read out once, when it is whole, and so is what became of a question or of a proposal. While it grows,
   * a screen reader would begin it again with every word. A browser has no announcement of its own: there the words
   * stand for a moment in a region that is read out (`spoken`).
   */
  function say(words: string) {
    if (!inFront.current) return;
    if (Platform.OS === 'web') setSpoken(words);
    else { try { AccessibilityInfo.announceForAccessibility(words); } catch { /* not available */ } }
  }
  useEffect(() => {
    if (!spoken) return;
    const gone = setTimeout(() => setSpoken(''), 5000);
    return () => clearTimeout(gone);
  }, [spoken]);

  // Each navigation carries one question. Keep arrivals in order while the previous
  // reply is in flight, including a repeat visit with the same prompt or another video.
  const consumedHandoff = useRef<CompassHandoff | null>(null);
  const pendingHandoffs = useRef<CompassHandoff[]>([]);
  useEffect(() => {
    if (handoff && handoff !== consumedHandoff.current && isCurrentDiscoveryScope(handoff.owner)) {
      consumedHandoff.current = handoff;
      if (handoff.passportPlan !== undefined) {
        const plan = takePassportPlan(handoff.passportPlan);
        if (plan) pendingHandoffs.current.push({ ...handoff, plan });
        else {
          setEntries(prev => [...prev, { kind: 'ai_text', id: 'expired_' + Date.now(), text: 'Open Passport again to check what you still share.' }]);
          say('Open Passport again to check what you still share.');
        }
        router.setParams({ prefillMessage: undefined, mediaId: undefined, passportPlan: undefined });
      } else {
        pendingHandoffs.current.push(handoff);
        router.setParams({ prefillMessage: undefined, mediaId: undefined });
      }
    }
    if (loading || streamingRef.current) return;
    const next = pendingHandoffs.current.shift();
    if (next && isCurrentDiscoveryScope(next.owner)) void send(next.prompt, next.mediaId, undefined, next.plan);
    // send uses the current render's city and conversation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff, loading]);

  function scrollToEnd() {
    setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 80);
  }

  // Wraps the nav-bar handler so we can also track whether the user is pinned
  // to the bottom (within a small threshold) — standard chat auto-follow.
  const onChatScroll = useCallback((e: any) => {
    navScrollHandler(e);
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const distanceFromBottom =
      contentSize.height - layoutMeasurement.height - contentOffset.y;
    followBottom.current = distanceFromBottom < 48;
  }, [navScrollHandler]);

  // While streaming, keep pinned to the newest text as the content grows —
  // unless the user has scrolled up.
  const onContentSizeChange = useCallback(() => {
    if (streamingRef.current && followBottom.current) {
      scroll.current?.scrollToEnd({ animated: false });
    }
  }, []);

  async function send(promptOverride?: string, mediaIdOverride?: string, retryId?: string, plan?: PassportPlan) {
    let text = (promptOverride ?? input).trim();
    if ((!text && !plan) || streamingRef.current || !mounted.current) return;
    streamingRef.current = true;
    setSpoken(''); // the last words may still stand there: if this try ends in the same ones, they have to be new to be read out
    const guard = plan && passportDispatch(plan, () => mounted.current);
    if (plan && guard) {
      setLoading(true);
      setCheckingPlan(true);
      const verified = await reviewPassportPlan(plan).catch(() => null);
      if (mounted.current) setCheckingPlan(false);
      if (!verified || !guard.current()) {
        streamingRef.current = false;
        if (mounted.current) {
          setLoading(false);
          setEntries(prev => [...prev.filter(e => e.id !== retryId), {
            kind: 'ai_text', id: 'expired_' + Date.now(),
            text: 'Shared plans could not be verified. Open Passport again to check what you still share.',
          }]);
          say('Shared plans could not be verified. Open Passport again to check what you still share.');
        }
        return;
      }
      text = verified;
    }
    const includeArea = !plan && !promptOverride && selectedArea && isCurrentDiscoveryScope(selectedArea.owner)
      && selectedArea.zone === sensingZoneHint() ? selectedArea.zone : null;
    setSelectedArea(null);
    if (!plan && !promptOverride) setInput('');

    // A missing acknowledgement cannot prove the server did not append the
    // question to the previous conversation. Bind it before sending.
    if (plan && thread.current.id) thread.current.passportScope = plan.social;
    const passportScope = plan?.social ?? thread.current.passportScope;
    const stillPermitted = () => passportScope == null || passportScope === currentSocialVersion();
    const pendingId = 'reply_' + Date.now(), hiddenThen = hiddenNow();
    const questionLabel = plan ? 'Make a plan from Passport' : text;
    setEntries((prev) => [
      ...(retryId ? prev.filter(e => e.id !== retryId) : [...prev, { kind: 'user' as const, id: 'u_' + Date.now(), text: questionLabel, passportScope }]),
      { kind: 'typing', id: pendingId, passportScope },
    ]);
    setLoading(true);
    followBottom.current = true;
    scrollToEnd();

    function finish(entry: ChatEntry) {
      if (!mounted.current || !stillPermitted()) return;
      setEntries(prev => prev.map(e => e.id === pendingId ? { ...entry, passportScope } : e));
    }
    try { await choicesSent(); if (!mounted.current || !stillPermitted()) return; // the answer must know what was hidden a moment ago
      const result = await postCompassAskStream(text, { currentCity, mediaId: mediaIdOverride, conversationId: thread.current.id, ...(includeArea ? { sensingZoneIds: [includeArea] } : {}) }, {
        ...(guard ? { guard } : {}),
        onDelta: (messageSoFar) => (!plan || plan.owner.isCurrent()) && finish({ kind: 'stream', id: pendingId, text: messageSoFar }),
      });
      if (!mounted.current || !stillPermitted() || (plan && !plan.owner.isCurrent())) return;
      if (result.data?.conversationId) thread.current = { id: result.data.conversationId, passportScope };
      if (result.ok && result.data?.message?.trim() && !result.data.fallback) {
        finish({ kind: 'rec', id: pendingId, rec: result.data, hiddenThen });
        say(`AI Buddy: ${result.data.message}`);
      } else {
        const message = errorCopy(result.data?.message,
          result.error === 'timeout' ? "Compass took too long to reply. Try again." :
          result.error === 'http_401' ? "Sign in to ask Compass a question." :
          result.error === 'http_429' ? "Compass has reached its request limit. Try again shortly." :
          "Compass couldn't finish this reply. Try again."
        );
        finish({ kind: 'ai_error', id: pendingId, text: message, prompt: plan ? '' : text, mediaId: mediaIdOverride, plan });
        say(message);
      }
    } catch {
      finish({ kind: 'ai_error', id: pendingId, text: "Compass couldn't finish this reply. Try again.", prompt: plan ? '' : text, mediaId: mediaIdOverride, plan });
      if (mounted.current && stillPermitted()) say("Compass couldn't finish this reply. Try again.");
    } finally {
      streamingRef.current = false;
      setLoading(false);
      if (followBottom.current) scrollToEnd();
    }
  }

  // Phase 4: confirm/decline an add_to_trip proposal. Nothing is written to a
  // trip until confirm succeeds server-side.
  const [resolvedProposals, setResolvedProposals] = useState<Record<string, 'confirmed' | 'declined' | 'busy' | 'expired'>>({});

  async function resolveProposal(
    rec: CompassAskResponse,
    proposal: CompassPendingProposal,
    decision: 'confirm' | 'decline',
    passportScope?: number,
  ) {
    if (passportScope != null && passportScope !== currentSocialVersion()) return;
    if (!rec.conversationId || resolvedProposals[proposal.proposalId]) return;
    const tell = (id: string, words: string) => {
      setEntries((prev) => [...prev, { kind: 'ai_text', passportScope, id: id + Date.now(), text: words }]);
      if (passportScope == null || passportScope === currentSocialVersion()) say(words);
    };
    setSpoken('');
    setResolvedProposals((p) => ({ ...p, [proposal.proposalId]: 'busy' }));
    const fn = decision === 'confirm' ? confirmCompassProposal : declineCompassProposal;
    const result = await fn(proposal.proposalId, rec.conversationId);
    if (!result.ok && result.error === 'http_410') {
      // Proposal expired server-side — show it as expired, don't re-enable the buttons.
      setResolvedProposals((p) => ({ ...p, [proposal.proposalId]: 'expired' }));
      tell('pexp_', `That proposal for "${proposal.title}" has expired. Just ask me again if you still want it.`);
      scrollToEnd();
      return;
    }
    if (!result.ok) {
      setResolvedProposals((p) => {
        const next = { ...p };
        delete next[proposal.proposalId];
        return next;
      });
      tell('perr_', "Couldn't update that proposal. Try again in a moment.");
      return;
    }
    setResolvedProposals((p) => ({ ...p, [proposal.proposalId]: decision === 'confirm' ? 'confirmed' : 'declined' }));
    tell('pok_', decision === 'confirm' ? `Added "${proposal.title}" to your trip.` : `Okay, I won't add "${proposal.title}".`);
    scrollToEnd();
  }

  // Phase 5: place cards route trip-adds through the existing PlanPicker flow —
  // the user confirms the write in the picker; nothing mutates on a bare tap.
  function addPlaceToPlan(place: CompassUiPlace) {
    planPicker.open({
      id:       place.id,
      type:     'place',
      title:    place.name,
      category: place.category ?? 'activity',
    });
  }

  // Phase 5: no dead-end quick actions — every whitelisted actionType lands on
  // a real screen (or continues the conversation).
  function handleAction(rec: CompassAskResponse, kind: string) {
    switch (kind) {
      case 'addTrip':
        planPicker.open({
          id:       rec.conversationId ?? 'compass_suggestion',
          type:     'compass_suggestion',
          title:    rec.message.slice(0, 120),
          category: 'activity',
        });
        break;
      case 'buildItinerary':
        send(`Build a 3-day itinerary based on: ${rec.message.slice(0, 80)}`);
        break;
      case 'askCommunity':
      case 'startPoll':
        router.push('/(tabs)/messages');
        break;
      case 'explore':
        router.push('/(tabs)/discovery' as any);
        break;
      // The one place or event the reply showed (ids the server checked), else the tab: lib/compassActionTarget.ts.
      case 'viewPlace': { const p = solePlaceCard(rec.uiBlocks); if (p) openPlace(p); else router.push('/(tabs)/discovery' as any); break; }
      case 'viewEvent': { const ev = soleEventCard(rec.uiBlocks); router.push((ev ? `/event/${ev.id}` : '/(tabs)/events') as any); break; }

      case 'openMap':
        // §35: this is Compass acting on an openMap action, not a map tab.
        router.push('/map?entry=compass' as any);
        break;
      case 'viewPassport':
        router.push('/(tabs)/passport' as any);
        break;
      case 'findBuddy':
        router.push('/(rent-a-buddy)' as any);
        break;
      case 'viewTrips':
        router.push('/(tabs)/trips' as any);
        break;
      case 'shareTip':
        router.push('/create' as any);
        break;
      default:
        break;
    }
  }

  // The first page opens with a question on a photograph. The conversation has the plain bar of the other pages.
  const { top } = useSafeAreaInsets(), asking = entries.length === 0 && !checkingPlan;
  const { onScroll, onHeroLayout, past } = useHeroClock(onChatScroll, top + 64);
  const onBack = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)/' as any));

  return (
    <KeyboardSafeScrollView style={{ backgroundColor: brand.paper }} offset={-barRoom}>
      {asking ? (
        <View style={[styles.bar, past && styles.barPast, { paddingTop: top + 8 }]} pointerEvents="box-none">
          <FrontStatusBar style={past ? 'dark' : 'light'} />
          <PhotoButton icon={ArrowLeft} label="Back" soft={past} onPress={onBack} />
          {past ? <Text style={styles.barName} aria-hidden>AI Buddy</Text> : null}
        </View>
      ) : (
        <AppHeader
          variant="detail" quiet
          title="AI Buddy"
          onBack={onBack}
        />
      )}
      <ScrollView keyboardShouldPersistTaps="handled"
        ref={scroll}
        contentContainerStyle={styles.content}
        onScroll={onScroll}
        onContentSizeChange={onContentSizeChange}
        scrollEventThrottle={16}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} tintColor={asking && !past ? brand.paper : brand.ink} progressViewOffset={asking ? top : 0} />
        }
      >
        {asking ? <CompassHero key="hero" city={currentCity} timeOfDay={timeOfDay} title="AI Buddy" onLayout={onHeroLayout} /> : null}
        {/* Phase 12: live-session surface: explicit start/stop, nudges, summary. Under one key on the first page and in
            the conversation, because it holds the session, its nudges and its summary. */}
        <View key="live" style={asking ? styles.liveOver : styles.liveTop}>
          <CompassLive
            raised={asking}
            refreshNonce={refreshNonce}
            onRefreshed={() => setRefreshing(false)}
          />
        </View>
        {checkingPlan && <Text key="checking" accessibilityLiveRegion="polite" style={[styles.aiText, styles.edge]}>Checking Passport permissions…</Text>}
        {entries.length === 0 ? (
          // Phase 10: context-aware Compass Home replaces the blank-chat state.
          <CompassHome
            key="home"
            onAsk={(prompt) => send(prompt)}
            onTimeOfDay={setTimeOfDay}
            refreshNonce={refreshNonce}
            onRefreshed={() => setRefreshing(false)}
          />
        ) : null}
        {entries.map((e) => {
          if (e.kind === 'user') {
            return (
              <View key={e.id} style={styles.userBubble}>
                <Text style={styles.userText}>{e.text}</Text>
              </View>
            );
          }
          if (e.kind === 'typing') {
            return (
              <View key={e.id} style={styles.answer} accessible accessibilityRole="progressbar" accessibilityLabel="AI Buddy is thinking" accessibilityLiveRegion="polite">
                <ReplyMark name="AI Buddy" />
                <Text style={styles.thinking}>Thinking…</Text>
                <View style={styles.bones}>
                  <ShimmerBox width="92%" height={18} borderRadius={9} />
                  <ShimmerBox width="64%" height={18} borderRadius={9} />
                </View>
              </View>
            );
          }
          if (e.kind === 'stream') {
            return (
              <View key={e.id} style={styles.answer}>
                <ReplyMark name="AI Buddy" />
                <Text style={styles.aiText} accessibilityLabel={Platform.OS === 'web' ? undefined : e.text}>{e.text}<Text aria-hidden>▌</Text></Text>
              </View>
            );
          }
          if (e.kind === 'ai_text') {
            return (
              <View key={e.id} style={styles.answer}>
                <ReplyMark name="AI Buddy" />
                <Text style={styles.aiText}>{e.text}</Text>
              </View>
            );
          }
          if (e.kind === 'ai_error') {
            return (
              <View key={e.id} style={[styles.answer, styles.failed]}>
                <Text style={styles.failedText}>{e.text}</Text>
                <Pill label="Retry" icon={RotateCcw} tone="ink" large style={styles.start} onPress={() => send(e.prompt, e.mediaId, e.id, e.plan)} disabled={loading} />
              </View>
            );
          }
          const rec = { ...e.rec, uiBlocks: shownBlocks(e.rec.uiBlocks, hidden, e.hiddenThen) }; return (
            <RecCard
              onAddPlaceToPlan={addPlaceToPlan}
              key={e.id}
              rec={rec}
              proposalStates={resolvedProposals}
              onProposal={(proposal, decision) => resolveProposal(e.rec, proposal, decision, e.passportScope)}
              onAction={(kind) => handleAction(rec, kind)}
            />
          );
        })}
      </ScrollView>

      {Platform.OS === 'web' ? <Text accessibilityLiveRegion="polite" style={styles.spoken}>{spoken}</Text> : null}

      {/* Phase 7 (§56): compass-prompt assistance above the input bar.
          - deterministic starters when the field is empty mid-conversation
            (the zero-state's starters are owned by CompassHome above);
          - an OPT-IN AI continuation once the traveler has typed. Both degrade
            to nothing when there is nothing to show, and nothing is ever sent
            automatically — a tap only fills the editable input. */}
      {(input.trim() === '' && entries.length > 0) || input.trim().length >= 1 ? (
        <View style={styles.assistBar}>
          {input.trim() === '' && entries.length > 0 ? (
            <CompassStarters
              starters={startersFromSuggestions(starterAssist.suggestions)}
              onSelect={(prompt) => setInput(prompt)}
            />
          ) : null}

          {input.trim().length >= 1 && aiWritingOn ? (
            aiOptIn ? (
              <View style={styles.aiZone}>
                <AiWritingAssist
                  proposals={promptAssist.proposals}
                  loading={promptAssist.loading}
                  heading="Improve this prompt"
                  onInsert={(p) => setInput(p.insertText)}
                />
                {!promptAssist.loading && promptAssist.proposals.length === 0 ? (
                  <Text style={styles.assistNote}>No AI suggestion right now.</Text>
                ) : null}
                <Pill label="Turn off AI suggestions" accessibilityLabel="Turn off AI prompt suggestions" style={styles.start} onPress={() => setAiOptIn(false)} />
              </View>
            ) : (
              <Pill label="Improve with AI" icon={Wand2} accessibilityLabel="Improve this prompt with AI" style={styles.start} onPress={() => setAiOptIn(true)} />
            )
          ) : null}
        </View>
      ) : null}

      {area && input.trim() ? (
        <Pressable
          style={({ pressed }) => [styles.area, pressed && styles.pressed]}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: areaSelected }} {...webState({ checked: areaSelected }, 'checkbox')}
          accessibilityLabel="Include my approximate area in this Compass reply"
          onPress={() => setSelectedArea(areaSelected ? null : { zone: area, owner: currentDiscoveryScope() })}
        >
          <View style={[styles.areaBox, areaSelected && styles.areaBoxOn]}>{areaSelected ? <Check size={15} strokeWidth={3} color={brand.paper} /> : null}</View>
          <Text style={styles.areaText}>{areaSelected ? 'Area included for this reply' : 'Include my area for this reply'}</Text>
        </Pressable>
      ) : null}
      <View style={styles.inputBar}>
        <Pressable
          style={({ pressed }) => [styles.layoverBtn, pressed && styles.pressed]}
          onPress={() => setLayoverOpen(true)}
          accessibilityLabel="Layover mode"
          accessibilityRole="button"
        >
          <Plane size={21} strokeWidth={2.2} color={brand.ink} />
        </Pressable>
        <View style={[styles.field, inField && styles.fieldOn]}>
          <TextInput
            style={[styles.input, boxShowsFocus]}
            onFocus={() => setInField(true)} onBlur={() => setInField(false)}
            placeholder="Ask about a place or a plan…" accessibilityLabel="Ask about a place or a plan"
            placeholderTextColor={brand.secondary}
            value={input}
            onChangeText={setInput}
            onSubmitEditing={() => send()}
            returnKeyType="send"
            editable={!loading}
          />
          <Pressable
            style={({ pressed }) => [styles.sendBtn, (loading || !input.trim()) && styles.sendBtnDisabled, pressed && styles.pressed]}
            onPress={() => send()}
            accessibilityLabel="Send message"
            accessibilityRole="button"
            accessibilityState={{ disabled: loading || !input.trim() }}
            disabled={loading || !input.trim()}
          >
            <ArrowUp size={22} strokeWidth={2.6} color={loading || !input.trim() ? brand.secondary : brand.ink} />
          </Pressable>
        </View>
      </View>
      {Platform.OS === 'ios' || !typing ? <View testID="tab-bar-room" style={{ height: barRoom }} /> : null}

      <LayoverModeSheet
        visible={layoverOpen}
        onClose={() => setLayoverOpen(false)}
      />
    </KeyboardSafeScrollView>
  );
}

// ── Rec card ──────────────────────────────────────────────────────────────────

const ACTION_ICONS: Record<string, LucideIcon> = {
  addTrip:        PlusCircle,
  buildItinerary: Map,
  askCommunity:   MessageCircle,
};

// The model sometimes returns a raw camelCase actionType (e.g. "explore") as
// the chip's `label` instead of a human-readable string — this canonical map
// is the source of truth for chip text so a raw key never reaches the UI.
// Keys must mirror the backend's ALLOWED_QUICK_ACTION_TYPES.
const ACTION_LABELS: Record<string, string> = {
  addTrip:        'Add to Trip',
  buildItinerary: 'Build Itinerary',
  askCommunity:   'Ask Community',
  explore:        'Explore Area',
  viewEvent:      'View Event',
  viewPlace:      'View Place',
  startPoll:      'Start Poll',
  shareTip:       'Share Tip',
  openMap:        'Open Map',
  viewPassport:   'View Passport',
  findBuddy:      'Find Buddy',
  viewTrips:      'View Trips',
};

/** A raw actionType key looks like "openMap"/"view_place" — never contains a
 *  space — while a genuine human label always does (or is a single common
 *  word we already know isn't one of our keys). Used only as a last-resort
 *  guard for actionTypes not yet in ACTION_LABELS. */
function isLikelyRawActionKey(label: string, actionType: string): boolean {
  return label === actionType;
}

function displayLabelFor(actionType: string, label: string): string {
  if (ACTION_LABELS[actionType]) return ACTION_LABELS[actionType];
  if (isLikelyRawActionKey(label, actionType)) {
    // Fall back to a readable form of the key itself rather than showing it raw.
    return actionType.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
  }
  return label;
}

function RecCard({
  rec,
  onAction,
  onProposal,
  proposalStates,
  onAddPlaceToPlan,
}: {
  rec: CompassAskResponse;
  onAction: (kind: string) => void;
  onProposal: (proposal: CompassPendingProposal, decision: 'confirm' | 'decline') => void;
  proposalStates: Record<string, 'confirmed' | 'declined' | 'busy' | 'expired'>;
  onAddPlaceToPlan: (place: CompassUiPlace) => void;
}) {
  // "Find Buddy" opens Rent a Buddy, which is served only while
  // rent_buddy_enabled is on (corrected 2026-12-30): with it off, the chip led to
  // the "COMING SOON" gate. While it is off the chip is not drawn.
  const rentABuddyOn = useRentABuddyFlag().enabled;
  const quickActions = (rec.quickActions ?? []).filter((a) => a.actionType !== 'findBuddy' || rentABuddyOn);
  return (
    <View style={styles.answer}>
      <ReplyMark name="AI Buddy" />
      <Text style={styles.aiText}>{rec.message}</Text>

      {/* Phase 5: dynamic UI blocks: server-validated, real tool entities only */}
      <CompassChatBlocks
        blocks={rec.uiBlocks}
        payload={rec.payload}
        onAddPlaceToPlan={onAddPlaceToPlan}
      />

      {(rec.pendingProposals ?? []).map((p) => {
        const state = proposalStates[p.proposalId], busy = state === 'busy';
        return (
          <View key={p.proposalId} style={styles.proposal}>
            <View style={styles.proposalTop}>
              <Text style={styles.proposalTitle}>
                Add "{p.title}" to {p.tripTitle ?? 'your trip'}?
              </Text>
            </View>
            <TicketTear ground={brand.paper} line="#C9CBD1" />
            <View style={styles.proposalFoot}>
              {state === 'confirmed' ? (
                <View style={styles.proposalAnswered}>
                  <Check size={20} strokeWidth={2.6} color={brand.ink} />
                  <Text style={styles.proposalDone}>Added</Text>
                </View>
              ) : state === 'declined' ? (
                <Text style={styles.proposalDone}>Declined</Text>
              ) : state === 'expired' ? (
                <Text style={styles.proposalDone}>Expired. Ask again to re-create it.</Text>
              ) : (
                <View style={styles.proposalActions}>
                  <Pill label="Confirm" accessibilityLabel={`Confirm: add ${p.title} to ${p.tripTitle ?? 'your trip'}`} tone="main" large style={styles.proposalMain} disabled={busy} onPress={() => onProposal(p, 'confirm')} />
                  <Pill label="Decline" accessibilityLabel={`Decline: do not add ${p.title}`} tone="paper" large disabled={busy} onPress={() => onProposal(p, 'decline')} />
                </View>
              )}
            </View>
          </View>
        );
      })}

      {quickActions.length > 0 ? (
        <View style={styles.actions}>
          {quickActions.map((a, i) => (
            <Pill
              key={a.actionType}
              label={displayLabelFor(a.actionType, a.label)}
              icon={ACTION_ICONS[a.actionType]}
              tone={i === 0 ? 'ink' : 'soft'}
              onPress={() => onAction(a.actionType)}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  pressed:       { transform: [{ scale: 0.975 }], opacity: 0.88 },
  edge:          { paddingHorizontal: EDGE },
  start:         { alignSelf: 'flex-start' },
  // The bar of the first page: its round button stays while the photograph leaves, and then gets the ground of the page.
  bar:           { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 2, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: EDGE - 4, paddingBottom: 8 },
  barPast:       { backgroundColor: brand.paper },
  barName:       { ...voice.card, fontSize: 18, lineHeight: 24, color: brand.ink },
  content:       { width: '100%', maxWidth: 720, alignSelf: 'center', gap: 30, paddingBottom: 30 },
  /** Over the lower edge of the photograph. */
  liveOver:      { marginTop: -60, paddingHorizontal: EDGE },
  liveTop:       { paddingTop: 10, paddingHorizontal: EDGE },
  userBubble:    { alignSelf: 'flex-end', maxWidth: '84%', marginRight: EDGE, backgroundColor: brand.ink, paddingHorizontal: 20, paddingVertical: 14, borderRadius: corner.tile, borderBottomRightRadius: 6 },
  userText:      { fontSize: 18, lineHeight: 25, fontWeight: '600', letterSpacing: -0.3, color: brand.paper },
  answer:        { gap: 14, paddingHorizontal: EDGE },
  aiText:        { fontSize: 19, lineHeight: 28, fontWeight: '500', letterSpacing: -0.3, color: brand.ink },
  spoken:        { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 },
  thinking:      { ...voice.card, color: brand.secondary },
  bones:         { gap: 11 },
  failed:        { marginHorizontal: EDGE, paddingHorizontal: 20, paddingVertical: 22, gap: 18, borderRadius: corner.tile, backgroundColor: brand.tint },
  failedText:    { ...voice.card, color: brand.ink },
  actions:       { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  proposal:      { borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.soft, marginTop: 4 },
  proposalTop:   { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 14 },
  proposalTitle: { ...voice.card, color: brand.ink },
  proposalFoot:  { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 20 },
  proposalActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  proposalMain:  { flexGrow: 1 },
  proposalAnswered: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  proposalDone:  { ...voice.button, color: brand.ink, flexShrink: 1 },
  assistBar:     { paddingHorizontal: 16, paddingTop: 10, gap: 8, backgroundColor: brand.paper },
  aiZone:        { gap: 8 },
  assistNote:    { fontSize: 15, lineHeight: 21, color: brand.secondary, paddingHorizontal: 4 },
  area:          { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 44, paddingHorizontal: 20 },
  areaBox:       { width: 26, height: 26, borderRadius: 8, borderWidth: 2, borderColor: brand.secondary, alignItems: 'center', justifyContent: 'center' },
  areaBoxOn:     { backgroundColor: brand.ink, borderColor: brand.ink },
  areaText:      { ...voice.button, fontSize: 15, color: brand.ink, flexShrink: 1 },
  inputBar:      { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingTop: 10, paddingBottom: 12, backgroundColor: brand.paper },
  field:         { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', minHeight: 56, borderRadius: 28, backgroundColor: brand.soft, borderWidth: 2, borderColor: brand.soft, paddingRight: 4 },
  fieldOn:       { borderColor: brand.ink, backgroundColor: brand.paper },
  input:         { flex: 1, minWidth: 0, fontSize: 17, letterSpacing: -0.2, minHeight: 52, color: brand.ink, paddingLeft: 18, paddingRight: 8, paddingVertical: 14 },
  sendBtn:       { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, backgroundColor: brand.orange, alignItems: 'center', justifyContent: 'center' },
  sendBtnDisabled: { backgroundColor: brand.line },
  layoverBtn:    { width: avatar.s56, height: avatar.s56, borderRadius: avatar.s56 / 2, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
});
