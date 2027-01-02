import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { SaveButton } from '../../src/components/SaveButton.tsx'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
/**
 * Gem detail screen
 * Route: /gems/[id]
 *
 * Shows full gem info, GPS check-in, save/unsave, share to Telegraph,
 * add to trip plan, and report.
 */
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { RouteBuilderSheet } from '../../src/components/RouteBuilderSheet';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { BadgeCheck, Bookmark, CalendarPlus, Clock, Flag, Gem, Check, MapPin, MapPinCheck, Navigation, Route, Send, ShieldQuestion, TriangleAlert, WifiOff } from 'lucide-react-native';
import { Modal, DraftInput } from '../../src/components/ui/Modal.tsx'; import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView.tsx'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { SHEET_PAD, SheetButton, SheetEnd, SheetFoot, SheetHandle, SheetHeader, SheetMessage, SheetRow, sheetLook } from '../../src/components/ui/SheetParts.tsx';
import { fieldBox, RadioMark } from '../../src/components/settings/SettingsUI.tsx';
import { closeThenRun } from '../../src/lib/deferredNavigate';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { getCurrentGps } from '../../src/services/location';
import { useGemDetail, useGemCheckin, useGemReport } from '../../src/hooks/useHiddenGems';
import { verificationBadge, sensitivityLabel, shareGemToTelegraph, gemVisitOutcomeSentence, type GemState, type GemConfidence, type HiddenGem } from '../../src/services/hiddenGems';
import { GemStateBadge } from '../../src/components/gems/GemStateBadge';
import { GemContributeSection } from '../../src/components/gems/GemContributeSection';
import { TripWishlistPicker, type AddToTripPayload } from '../../src/components/discovery/TripWishlistPicker'; import { GemTripPlanPicker } from '../../src/components/gems/GemTripPlanPicker';
import { ReviewsSection } from '../../src/components/ReviewsSection';
import { WorthItVoteRow } from '../../src/components/WorthItVoteRow';
import { PlaceInfoSection } from '../../src/components/place/PlaceInfoSection';
import { DetailRow, EDGE, Facts, FootButton, PhotoPage, PhotoPageLoading, PhotoSlot, PillButton, Section, TicketCard, Words, type Fact } from '../../src/components/place/PhotoPage.tsx';
import { PageProblem } from '../../src/components/place/PageProblem.tsx'; import { PhotoWords } from '../../src/components/place/PhotoWords.tsx';
import { getCanonicalPlace } from '../../src/services/places';
import type { CanonicalPlace } from '../../src/types/canonicalPlace';
import { GemMapPreview } from '../../src/components/discovery/GemMapPreview';
import { useSession } from '../../src/context/SessionContext';
import { useNavBarScrollHandler } from '../../src/hooks/useNavBarCollapse';
import { ThreadPickerSheet } from '../../src/components/ThreadPickerSheet';
import { StampButton } from '../../src/components/stamps/StampButton'; import { TicketShape } from '../../src/components/ui/Ticket.tsx';
import { codeWords } from '../../src/lib/codeWords.ts';
import { gemLayoverWords, gemPriceWords } from '../../src/lib/gemWords.ts';
import * as Sentry from '@sentry/react-native';
import { useAuthAnnouncement } from '../../src/hooks/useAuthAnnouncement.ts';
import { brand, corner, displayText, voice } from '../../src/theme/brand.ts'; import { errorCopy } from '../../src/lib/errorCopy.ts';

// ── What is known about it, in small print ─────────────────────────────────────

function Fineprint({ gem }: { gem: HiddenGem }) {
  const isHidden  = gem.coordsPrecision === 'hidden';
  const isApprox  = gem.coordsPrecision === 'approximate';
  const open = gem.sensitivityLevel === 'public' && gem.coordsPrecision === 'exact', checked = gem.verificationLevel !== 'unverified';
  const detail = isHidden
    ? 'Exact location is not shown.'
    : isApprox
    ? 'Showing approximate neighborhood location only.'
    : null;
  const Shield = checked ? BadgeCheck : ShieldQuestion;

  return (
    <View style={styles.fine}>
      <View style={styles.fineRow}>
        <Shield size={19} strokeWidth={2.2} color={checked ? brand.ink : brand.secondary} />
        <Text style={[styles.fineText, checked && styles.fineStrong]}>{verificationBadge(gem.verificationLevel)}</Text>
      </View>
      {open ? null : (
        <View style={styles.fineRow}>
          <Navigation size={19} strokeWidth={2.2} color={brand.secondary} />
          <View style={styles.flex}>
            <Text style={[styles.fineText, styles.fineStrong]}>{sensitivityLabel(gem.sensitivityLevel)}</Text>
            {detail ? <Text style={styles.fineText}>{detail}</Text> : null}
          </View>
        </View>
      )}
      {/* A large nought says less than a small one. */}
      {gem.saveCount > 0 ? null : (
        <View style={styles.fineRow}><Bookmark size={19} strokeWidth={2.2} color={brand.secondary} /><Text style={styles.fineText}>{gem.saveCount} saved</Text></View>
      )}
    </View>
  );
}

// ── GPS Check-in sheet ─────────────────────────────────────────────────────────

function CheckinModal({
  visible,
  gemId,
  tripId,
  onClose,
  onSuccess,
}: {
  visible: boolean;
  gemId: string;
  tripId?: string;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { checkin, loading, result, error } = useGemCheckin();

  const handleCheckin = useCallback(async () => {
    const gps = await getCurrentGps();
    if (!gps.granted || gps.lat == null || gps.lng == null) {
      Alert.alert('Location required', 'Please allow location access to verify your visit.');
      return;
    }
    await checkin(gemId, gps.lat, gps.lng, tripId);
  }, [gemId, tripId, checkin]);

  const good = result != null && result.withinRange && !result.isSuspicious;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={sheetLook.scrimAround}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <View style={sheetLook.page}>
          <SheetHandle />
          <SheetHeader title="Verify Your Visit" onClose={onClose} closeLabel="Close visit verification" />
          {result == null ? (
            <>
              <Text style={styles.sheetWords}>
                Stand within 200 m of this gem and tap to verify your visit. GPS verification
                earns community trust points and can upgrade the gem's verification level.
              </Text>
              {error ? <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={[styles.sheetWords, styles.sheetError]}>{error}</Text> : null}
              <SheetFoot>
                <SheetButton label="Check In" icon={MapPinCheck} onPress={handleCheckin} busy={loading} disabled={loading} />
              </SheetFoot>
            </>
          ) : (
            <>
              {good ? (
                <SheetMessage
                  icon={Check} title="Visit Verified!"
                  text={`You were ${result.distanceM != null ? `${result.distanceM} m` : 'nearby'}.${result.verificationUpgraded ? ' This gem has been upgraded to Community Verified!' : ''}`}
                />
              ) : (
                <SheetMessage
                  icon={TriangleAlert} failed title={result.error === 'too_far' ? 'Too Far Away' : 'Check-in Flagged'}
                  text={result.error === 'too_far'
                    ? `You need to be within 200 m. You were ${result.distanceM != null ? `${result.distanceM} m` : 'too far'}.`
                    : 'Your location data was flagged for review. Manual verification may be needed.'}
                />
              )}
              <SheetFoot><SheetButton tone="ink" label="Done" onPress={() => { onSuccess(); onClose(); }} /></SheetFoot>
            </>
          )}
          <SheetEnd />
        </View>
      </View>
    </Modal>
  );
}

// ── Report sheet ───────────────────────────────────────────────────────────────

const REPORT_REASONS = [
  { key: 'inaccurate', label: 'Inaccurate information' },
  { key: 'unsafe',     label: 'Safety concern' },
  { key: 'outdated',   label: 'Place no longer exists' },
  { key: 'duplicate',  label: 'Duplicate listing' },
  { key: 'spam',       label: 'Spam or fake' },
  { key: 'offensive',  label: 'Offensive content' },
  { key: 'other',      label: 'Other' },
];

function ReportModal({ visible, gemId, onClose }: { visible: boolean; gemId: string; onClose: () => void }) {
  const { report, loading, done } = useGemReport();
  const [reason, setReason]       = useState('');
  const [notes, setNotes]         = useState('');

  if (done) {
    return (
      <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
        <View style={sheetLook.scrimAround}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
          <View style={sheetLook.page}>
            <SheetHandle />
            <SheetMessage icon={Check} title="Report Submitted" text="Thank you. Our team will review this gem." />
            <SheetFoot><SheetButton tone="ink" label="Close" onPress={onClose} /></SheetFoot>
            <SheetEnd />
          </View>
        </View>
      </Modal>
    );
  }

  const close = () => { setReason(''); setNotes(''); onClose(); };
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <KeyboardSafeScrollView style={sheetLook.scrimAround}>
        <View style={[sheetLook.page, styles.reportSheet]}>
          <SheetHandle />
          <SheetHeader title="Report this Gem" onClose={close} closeLabel="Close report" />
          <FormScrollView style={styles.reportBody} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
            {REPORT_REASONS.map((r) => (
              <SheetRow
                key={r.key} label={r.label}
                accessibilityRole="radio" accessibilityLabel={r.label} accessibilityState={{ checked: reason === r.key }}
                onPress={() => setReason(r.key)}
                trailing={<RadioMark on={reason === r.key} />}
              />
            ))}
            <DraftInput
              style={styles.notesInput}
              value={notes}
              onChangeText={setNotes}
              accessibilityLabel="Additional notes (optional)"
              placeholder="Additional notes (optional)"
              placeholderTextColor={brand.secondary}
              multiline
              maxLength={500}
              textAlignVertical="top"
            />
          </FormScrollView>
          <SheetFoot>
            <SheetButton label="Submit Report" busy={loading} disabled={!reason || loading} onPress={() => { if (reason) void report(gemId, reason, notes || undefined); }} />
          </SheetFoot>
          <SheetEnd />
        </View>
      </KeyboardSafeScrollView>
    </Modal>
  );
}

// ── Main screen ───────────────────────────────────────────────────────────────

export default function GemDetailScreen() {
  const scope = usePrivateSurfaceKey();
  const { id } = useLocalSearchParams<{ id: string }>();
  return <GemDetailForViewer key={`${scope}:${id}`} />;
}
function GemDetailForViewer() {
  const { id, tripId: tripParam } = useLocalSearchParams<{ id: string; tripId?: string }>(); const tripId = typeof tripParam === 'string' && tripParam ? tripParam : undefined; // the trip this gem was opened from: it can reveal the exact place
  const router  = useRouter();
  const { isAuthed } = useSession();
  const navBarScrollHandler = useNavBarScrollHandler();

  const { gem, savedByMe, guideProfile, loading, error, refresh, refreshQuietly } = useGemDetail(id!, tripId);

  const [showCheckin,     setShowCheckin]     = useState(false);
  const [showReport,      setShowReport]      = useState(false);
  const [sharing,         setSharing]         = useState(false);
  const [builderVisible,  setBuilderVisible]  = useState(false);
  const [pickerVisible,   setPickerVisible]   = useState(false); const [planPickerVisible, setPlanPickerVisible] = useState(false); // TM-social PLAT-F37: the trip PLAN (POST /hidden-gems/:id/plan); pickerVisible is the trip WISHLIST
  const [destination, setDestination] = useState<{ gemId: string; place: CanonicalPlace } | null>(null);
  const canonicalPlace = destination && destination.gemId === gem?.id && destination.place.id === gem.canonicalPlaceId
    ? destination.place : null;

  // §16.3 — after a structured contribution the backend re-derives the gem's
  // (still community-derived, not flipped) state + confidence. Hold an optional
  // override so the visible status updates in place; falls back to the gem's own
  // projection. Degrades cleanly when the payload never carried a gemState.
  const [stateOverride, setStateOverride] = useState<{
    gemState: GemState | null;
    gemConfidence: GemConfidence | null;
  } | null>(null);
  const handleContributed = useCallback(
    (gemState: GemState | null, gemConfidence: GemConfidence | null) => {
      setStateOverride({ gemState, gemConfidence });
    },
    [],
  );

  // Fetch the canonical place (FSQ-enriched phone, hours, address) whenever the
  // gem carries a canonicalPlaceId.  Failures are silent — falls back to
  // user-entered description/category only.
  useEffect(() => {
    setDestination(null);
    if (!gem?.canonicalPlaceId) return;
    const { id: gemId, canonicalPlaceId } = gem;
    let cancelled = false;
    void getCanonicalPlace(canonicalPlaceId).then(place => {
      if (!cancelled && place?.id === canonicalPlaceId) setDestination({ gemId, place });
    }).catch(() => { /* Keep the gem description when place details are unavailable. */ });
    return () => { cancelled = true; };
  }, [gem?.id, gem?.canonicalPlaceId]);

  const gemPickerPayload: AddToTripPayload | null = gem ? {
    id:       gem.id,
    name:     gem.name,
    category: gem.category ?? 'place',
    type:     'hidden_gem',
    address:  [gem.neighborhood, gem.city, gem.country].filter(Boolean).join(', ') || null,
    lat:      (gem as any).coordsPrecision === 'exact' ? (gem as any).lat : null,
    lng:      (gem as any).coordsPrecision === 'exact' ? (gem as any).lng : null,
  } : null;

  const handleAddToPlan = useCallback(() => {
    if (!gem) return;
    setPlanPickerVisible(true);
  }, [gem]);

  // Pick one of your chats to share the gem into (it used to ask for a raw
  // Thread ID, which nobody knows).
  const [showShare, setShowShare] = useState(false);

  const handleShare = useCallback(() => {
    if (!gem || sharing) return; // in-flight guard: don't reopen the prompt mid-request
    setShowShare(true);
  }, [gem, sharing]);

  // A ref, not the `sharing` state, guards a double tap on a chat row: both
  // taps can land before the re-render that would show sharing = true.
  const sharingRef = useRef(false);
  const submitShare = useCallback(async (threadId: string) => {
    setShowShare(false);
    if (!gem || !threadId || sharingRef.current) return;
    sharingRef.current = true;
    setSharing(true);
    try {
      await shareGemToTelegraph(gem.id, threadId);
      Alert.alert('Shared', `${gem.name} was shared to the chat.`);
    } catch (e: any) {
      Alert.alert('There was a problem', errorCopy(e, 'Failed to share'));
    } finally {
      sharingRef.current = false;
      setSharing(false);
    }
  }, [gem]);

  // The service error can quote the underlying row or the user's input.
  // Keep the operation and screen for diagnostics and the visible retry.
  const loadProblem = loading ? null : error ? 'We could not load this place right now.' : !gem ? 'This gem is unavailable. It may be private or have been removed.' : null;
  const { attempt, beginAttempt } = useAuthAnnouncement(loadProblem);
  useEffect(() => {
    if (error) {
      try {
        Sentry.captureException(new Error('Gem detail load failed'), { tags: { screen: 'gems/[id]' } });
      } catch { /* The recovery actions must remain available. */ }
    }
  }, [error, id]);

  const goBack = () => returnToPreviousScreen('/(tabs)/discovery');

  if (loading) return <PhotoPageLoading onBack={goBack} backLabel="Go Back" />;

  if (error || !gem) {
    return (
      <PageProblem icon={error ? WifiOff : Gem} words={loadProblem ?? ''} attempt={attempt} onBack={goBack} backLabel="Go Back" retryLabel="Try Again"
        onRetry={error ? () => { beginAttempt(); void refresh(); } : undefined} />
    );
  }

  const whyNoCheckin = checkinObstacle(gem), where = [gem.neighborhood, gem.city, gem.country].filter(Boolean).join(', '), outcome = gemVisitOutcomeSentence(gem.visitOutcomes);
  const facts: Fact[] = [];
  if (gem.priceRange) facts.push({ value: gemPriceWords(gem.priceRange), label: 'Price' });
  if (gem.layoverSafe && gem.minimumLayoverMinutes) facts.push({ value: gemLayoverWords(gem.minimumLayoverMinutes), label: 'or more of layover' });
  if (gem.saveCount > 0) facts.push({ value: String(gem.saveCount), label: 'Saved' });

  return (
    <>
      <PhotoPage
        name={gem.name}
        // The gem's own photo is a storage ref in a PRIVATE bucket (the bare post-media/<path> the upload returns): only
        // CachedImage signs it, and that is what the page draws it with.
        photo={gem.imageUrl} city={gem.city} mark={Gem}
        above={gem.category ? <Text style={styles.kind}>{codeWords(gem.category)}</Text> : null}
        below={<PhotoWords line={where || null} city={gem.imageUrl ? null : gem.city} thing="gem" />}
        onBack={goBack} backLabel="Go Back" onScroll={navBarScrollHandler}
        buttons={(
          <PhotoSlot>
            <SaveButton entityType="gem" entityId={id!} initialSaved={savedByMe} recordRankOutcome={false} size={22} tint={brand.ink} onSavedChange={() => { if (gem.sensitivityLevel === 'reveal_after_save') void refreshQuietly(); }} />
          </PhotoSlot>
        )}
        foot={(
          <>
            <FootButton label="Add to Plan" icon={CalendarPlus} onPress={handleAddToPlan} />
            {whyNoCheckin ? null : <FootButton label="Check In" icon={MapPinCheck} tone="ink" onPress={() => setShowCheckin(true)} />}
          </>
        )}
      >
        {/* The words of whoever handed it over come first. The category stands on the photograph already. */}
        {gem.description ? <Section testID="gem-about" style={styles.about}><PlaceInfoSection description={gem.description} category="" /></Section> : null}

        {/* §16 / §46.1 — calm gem-state status + confidence + protective note.
            Prefers a fresh contribution-derived projection when present;
            renders nothing when the payload has no gemState (degrade). */}
        <View style={styles.status}>
          <GemStateBadge
            state={stateOverride ? stateOverride.gemState : gem.gemState}
            confidence={stateOverride ? stateOverride.gemConfidence : gem.gemConfidence}
            showConfidence
            showNote
            size="full"
            ground="paper"
          />
          <Fineprint gem={gem} />
        </View>

        <Facts facts={facts} />
        {gem.bestTimeToGo ? <Section style={styles.close}><DetailRow icon={Clock} title={gem.bestTimeToGo} note="Best time" /></Section> : null}

        {/* §16.1 OUTCOME — what verified visitors found when they went
            (census-media §21). Shown only when the server's floor allows a number. */}
        {outcome ? <Section style={styles.close}><DetailRow icon={BadgeCheck}><Text style={styles.outcome} accessibilityRole="text">{outcome}</Text></DetailRow></Section> : null}

        {gem.safetyNotes ? (
          <Section>
            <View style={styles.safety}>
              <View style={styles.safetyHead}>
                <TriangleAlert size={24} strokeWidth={2.3} color={brand.ink} />
                <Text accessibilityRole="header" style={styles.safetyTitle}>Safety Notes</Text>
              </View>
              <Words>{gem.safetyNotes}</Words>
            </View>
          </Section>
        ) : null}

        {/* Privacy-safe: a note stands in for the map where the place is hidden or not known. */}
        <Section title="Location">
          <GemMapPreview
            lat={gem.lat}
            lng={gem.lng}
            coordsPrecision={gem.coordsPrecision}
            locationLabel={where || null}
          />
          {whyNoCheckin ? (
            <View style={styles.noCheckin}>
              <Text style={styles.fineText}>{whyNoCheckin}</Text>
              <PillButton label="Check In" accessibilityLabel="Check In" icon={MapPinCheck} disabled hint={whyNoCheckin} onPress={() => setShowCheckin(true)} />
            </View>
          ) : null}
        </Section>

        {/* The place itself, when this gem has been linked to one: its page, and the phone, hours and address of its listing. */}
        {canonicalPlace ? (
          <Section title="The place">
            <TicketCard icon={MapPin} title={canonicalPlace.name} note="See destination" accessibilityLabel={`See ${canonicalPlace.name} destination page`}
              onPress={() => router.push(`/place/${gem.canonicalPlaceId}` as any)} />
            <View style={styles.linked}><PlaceInfoSection place={canonicalPlace} description={gem.description ? '' : undefined} category="" /></View>
          </Section>
        ) : null}

        {gem.localEtiquette ? <Section title="Local Etiquette"><Words>{gem.localEtiquette}</Words></Section> : null}

        {gem.vibeTags.length > 0 ? (
          <Section title="Vibes">
            <View style={styles.vibes}>{gem.vibeTags.map((t) => <Text key={t} style={styles.vibe}>#{t}</Text>)}</View>
          </Section>
        ) : null}

        {guideProfile ? (
          <Section title="Verified by Local Guide">
            <View style={styles.guide}>
              <View style={styles.level} accessible accessibilityLabel={`Level ${guideProfile.guideLevel}`}>
                <View style={StyleSheet.absoluteFill}><TicketShape width={92} height={64} tilted /></View>
                <View><Text style={styles.levelText}>Lv {guideProfile.guideLevel}</Text></View>
              </View>
              <View style={styles.flex}>
                {guideProfile.bio ? <Text style={styles.bio}>{guideProfile.bio}</Text> : null}
                <Text style={styles.fineText}>
                  {typeof guideProfile.contributionCount === 'number'
                    ? `${guideProfile.contributionCount} contributions · `
                    : ''}
                  {guideProfile.cityExpertise.join(', ')}
                </Text>
              </View>
            </View>
          </Section>
        ) : null}

        {/* Worth-It / Skip-It voting. Public, so not for a gem shown to this person through a circle. */}
        {gem.canReact === false ? null : <Section><WorthItVoteRow entityId={gem.id} entityType="gem" /></Section>}

        {/* §16.3 — structured contributions (observations). */}
        <View style={styles.contribute}>
          <GemContributeSection
            gemId={gem.id}
            isAuthed={isAuthed}
            onContributed={handleContributed}
          />
        </View>

        {/* Reviews belong to the linked place. Gem voting is independent. */}
        {canonicalPlace ? (
          <Section>
            <ReviewsSection
              entityType="place"
              key={canonicalPlace.id}
              entityId={canonicalPlace.id}
              entityName={canonicalPlace.name}
              canReview={isAuthed}
            />
          </Section>
        ) : null}

        <Section title="Pass it on">
          <View style={styles.actions}>
            {gem?.id && gem.canReact !== false ? (
              <View style={styles.stamp}>
                <StampButton
                  entityType="gem"
                  entityId={gem.id}
                  // The page's own answer has no stamp state, so the button
                  // reads the count and the viewer's stamp itself.
                  iconSize={24}
                />
              </View>
            ) : null}
            {gem.canShare === false ? null : <PillButton label="Share" accessibilityLabel="Share" icon={Send} tone="ink" busy={sharing} disabled={sharing} onPress={handleShare} />}
            <PillButton label="Add to Route" accessibilityLabel="Add to Route" icon={Route} onPress={() => setBuilderVisible(true)} />
            <PillButton label="Report" accessibilityLabel="Report" icon={Flag} onPress={() => setShowReport(true)} />
          </View>
        </Section>
      </PhotoPage>

      {/* Modals */}
      <CheckinModal
        visible={showCheckin}
        gemId={gem.id}
        tripId={tripId}
        onClose={() => setShowCheckin(false)}
        onSuccess={refresh}
      />
      <ReportModal
        visible={showReport}
        gemId={gem.id}
        onClose={() => setShowReport(false)}
      />
      <ThreadPickerSheet
        visible={showShare}
        title="Share to a chat"
        onCancel={() => setShowShare(false)}
        onPick={submitShare}
      />

      {/* Route builder — pre-seeds this gem as the first stop */}
      <RouteBuilderSheet
        visible={builderVisible}
        onClose={() => setBuilderVisible(false)}
        onRouteCreated={(route) => { setBuilderVisible(false); router.push(`/route/${route.plan.id}` as any); }} // open it, as Discovery and the trip plan do
        initialStops={gem ? [{
          id:         gem.id,
          title:      gem.name,
          lat:        (gem as any).lat ?? null,
          lng:        (gem as any).lng ?? null,
          sourceType: 'hidden_gem',
          sourceId:   gem.id,
          category:   (gem as any).category ?? undefined,
        }] : undefined}
      />
      <TripWishlistPicker
        place={gemPickerPayload}
        visible={pickerVisible && !!gem}
        onClose={() => setPickerVisible(false)}
      />
      {gem ? (
        <GemTripPlanPicker
          gemId={gem.id}
          gemName={gem.name}
          visible={planPickerVisible}
          onClose={() => setPlanPickerVisible(false)}
          onOpenWishlist={gem.canReact === false ? undefined : () => closeThenRun(() => setPlanPickerVisible(false), () => setPickerVisible(true))} // a trip's saved places are seen by its whole crew
        />
      ) : null}
    </>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  kind: { fontSize: 18, lineHeight: 24, fontWeight: '700', letterSpacing: -0.4, color: brand.paper },
  status: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: EDGE, paddingTop: 24, gap: 10 },
  fine: { gap: 8 },
  fineRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  fineText: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  fineStrong: { fontWeight: '700', color: brand.ink },
  about: { marginTop: 24 },
  close: { marginTop: 18 },
  outcome: { fontSize: 17, lineHeight: 24, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  safety: { backgroundColor: brand.tint, borderRadius: corner.card, padding: 22, gap: 10 },
  safetyHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  safetyTitle: { ...voice.card, color: brand.ink, flexShrink: 1 },
  noCheckin: { gap: 14, marginTop: 18 },
  linked: { marginTop: 14 },
  vibes: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 4 },
  vibe: { ...displayText(24), color: brand.ink },
  guide: { flexDirection: 'row', alignItems: 'center', gap: 20 },
  level: { width: 92, height: 64, alignItems: 'center', justifyContent: 'center' },
  levelText: { ...displayText(24), color: brand.ink },
  bio: { fontSize: 17, lineHeight: 25, letterSpacing: -0.3, color: brand.ink, marginBottom: 4 },
  contribute: { marginTop: 40, width: '100%', maxWidth: 720, alignSelf: 'center' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  stamp: { minWidth: 56, minHeight: 48, paddingHorizontal: 12, borderRadius: 24, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },

  sheetWords: { fontSize: 17, lineHeight: 25, letterSpacing: -0.3, color: brand.ink, paddingHorizontal: SHEET_PAD, paddingBottom: 8 },
  sheetError: { fontWeight: '700', color: brand.strong },
  reportSheet: { maxHeight: '90%' },
  reportBody: { flexGrow: 0, flexShrink: 1 },
  notesInput: { ...fieldBox, minHeight: 110, marginHorizontal: SHEET_PAD, marginTop: 10, paddingTop: 14 },
});

/**
 * Why this visitor cannot check in here, or null when they can. The server
 * compares the position with the exact place, so it refuses a check-in by
 * somebody who may not see that place.
 */
function checkinObstacle(gem: Pick<HiddenGem, 'coordsPrecision' | 'sensitivityLevel'>): string | null {
  if (gem.coordsPrecision === 'exact') return null;
  switch (gem.sensitivityLevel) {
    case 'reveal_after_save':
      return 'Save this gem to see its exact place. Then you can check in.';
    case 'reveal_after_acceptance':
      // The server's rule (resolveGemCoords): being on a trip with the gem is not enough.
      return 'The exact place is shown only in a trip where the person who added this gem put it in the plan. Open the gem from that trip to check in.';
    default:
      return 'The exact place of this gem is not shown, so a visit cannot be checked.';
  }
}
