/**
 * Quick Signal composer (Intelligence Gathering / IG-03) — the <=5-second
 * structured report.
 *
 * Launched from a place (subjectId prefilled) or with a venue category. Location
 * and time are prefilled and verified privately (coordinates are never shown and
 * never attached to a public post — the write defaults to `private` visibility).
 * There is NO free-text caption anywhere: the traveler taps one option and a
 * structured observation is sent. Every write carries an Idempotency-Key
 * (minted inside the service / PromptBlock).
 *
 * Gating (inert no-op when off): the whole screen requires
 * `intel_capture_quick_signal`. It is fully suppressed during an active Safe
 * Return / emergency. It never shows a blank/unknown-subject prompt.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useLocalSearchParams, router } from 'expo-router';
import { MapPin, Signpost, Sparkles } from 'lucide-react-native';
import { space } from '../../src/theme/tokens';
import { brand } from '../../src/theme/brand';
import { IntelModalScaffold } from '../../src/components/intel/IntelModalScaffold';
import { PromptBlock } from '../../src/components/intel/PromptBlock';
import { OptionPills } from '../../src/components/intel/OptionPills';
import { DisclosureControl } from '../../src/components/intel/DisclosureControl';
import { IntelNotice, SuppressedNotice, PrivateLocationBadge, SentToast } from '../../src/components/intel/IntelBits';
import { IntelConsentGate } from '../../src/components/intel/IntelConsentGate';
import { SettingsButton } from '../../src/components/settings/SettingsUI';
import { useIntelPrompts } from '../../src/hooks/useIntelPrompts';
import { getCurrentGps } from '../../src/services/location';
import { readIntelConsent, hasValidConsent, type IntelConsentRead } from '../../src/services/intelConsent';
import {
  QUICK_SIGNAL_PROMPTS,
  QUICK_SIGNAL_CONTEXTS,
  VENUE_CATEGORIES,
  VENUE_LABELS,
  VENUE_QUESTION_SETS,
  DEFAULT_VISIBILITY,
  PARTY_SIZE_BUCKETS,
  PARTY_SIZE_LABELS,
  PARTY_SIZE_PROMPT,
  type QuickSignalContext,
  type VenueCategory,
  type PromptQuestion,
  type PartySizeBucket,
  type CommercialDisclosure,
} from '../../src/lib/intel/contracts';

function asContext(v: string | undefined): QuickSignalContext {
  return (QUICK_SIGNAL_CONTEXTS as readonly string[]).includes(v ?? '') ? (v as QuickSignalContext) : 'arrival';
}
function asVenue(v: string | undefined): VenueCategory | null {
  return (VENUE_CATEGORIES as readonly string[]).includes(v ?? '') ? (v as VenueCategory) : null;
}

/** Build a standalone PromptQuestion for a bare Quick Signal context. */
function contextQuestion(context: QuickSignalContext): PromptQuestion {
  const phase1 = context === 'arrival' || context === 'inside' || context === 'entrance';
  return {
    id: context,
    topic: context,
    prompt: QUICK_SIGNAL_PROMPTS[context].prompt,
    kind: 'context',
    context,
    options: QUICK_SIGNAL_PROMPTS[context].options,
    phase1,
  };
}

export default function QuickSignalScreen() {
  const params = useLocalSearchParams<{
    subjectId?: string;
    subjectName?: string;
    venue?: string;
    context?: string;
    zoneId?: string;
    /** 'conflict' when opened as a §10 contradiction-resolution re-ask. */
    reason?: string;
  }>();

  const subjectId = typeof params.subjectId === 'string' ? params.subjectId : undefined;
  const subjectName = typeof params.subjectName === 'string' ? params.subjectName : undefined;
  const zoneId = typeof params.zoneId === 'string' ? params.zoneId : null;
  const venue = asVenue(params.venue);
  const context = asContext(params.context);
  const conflictReask = params.reason === 'conflict';

  const { captureEnabled, safeReturnActive, trailEnabled } = useIntelPrompts();

  const [verified, setVerified] = useState(false);
  const [sent, setSent] = useState(false);
  // §independent-group signal: the "who are you here with?" answer, collected once
  // and attached to every label-eligible write on this screen. Null = skipped
  // (the server fail-closes: no group_key, no credit toward the group floor).
  const [partySize, setPartySize] = useState<PartySizeBucket | null>(null);
  // §22 commercial disclosure — declared once, attached to every write here. Null
  // (nothing declared) sends nothing; the server defaults to 'none'.
  const [disclosure, setDisclosure] = useState<CommercialDisclosure | null>(null);
  // D4 Intelligence Contributions consent. `undefined` = still loading; the server
  // is authoritative and enforces regardless, so this only gates the UI so we show
  // the disclosure/consent surface before the first capture. An UNREADABLE answer
  // is its own state: it is not "never consented", and showing the first-use gate
  // over it would ask a person who already agreed to agree again.
  const [consentRead, setConsentRead] = useState<IntelConsentRead | undefined>(undefined);
  const [consentAttempt, setConsentAttempt] = useState(0);
  const [lastObservation, setLastObservation] = useState<{ id: string; claimType: string; value: unknown } | null>(null);
  const timeLabel = useMemo(
    () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
    [],
  );
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Privately verify presence (coordinates are never displayed or sent here).
  useEffect(() => {
    let alive = true;
    getCurrentGps()
      .then((r) => {
        if (alive) setVerified(!!r.granted && r.lat != null && r.lng != null);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (closeTimer.current) clearTimeout(closeTimer.current);
    };
  }, []);

  // Load the authoritative consent state when capture is otherwise available, and
  // again on Retry. `alive` drops a read that a newer one (or unmount) superseded.
  useEffect(() => {
    if (!captureEnabled || !subjectId) return;
    let alive = true;
    setConsentRead(undefined);
    readIntelConsent()
      .then((read) => { if (alive) setConsentRead(read); })
      .catch(() => { if (alive) setConsentRead({ status: 'unreadable', reason: 'network' }); });
    return () => { alive = false; };
  }, [captureEnabled, subjectId, consentAttempt]);

  const venueQuestions: PromptQuestion[] = useMemo(
    () => (venue ? VENUE_QUESTION_SETS[venue].arrival : [contextQuestion(context)]),
    [venue, context],
  );

  const singleQuick = !venue; // one prompt → success state after the send

  // The party question is asked only when at least one prompt on this screen is
  // label-eligible (a crowd/queue/access signal that can feed a public live
  // label). Exit/movement-only screens never show it.
  const labelEligible = useMemo(() => venueQuestions.some((q) => q.phase1), [venueQuestions]);

  function handleSent(_q: PromptQuestion, _option: string, observation?: { id: string; claimType: string; value: unknown }) {
    if (observation?.id) setLastObservation({ id: observation.id, claimType: observation.claimType, value: observation.value });
    if (!singleQuick) return;
    setSent(true);
    // Auto-close only when there's no follow-up Moment affordance to offer.
    if (!observation?.id) {
      if (closeTimer.current) clearTimeout(closeTimer.current);
      closeTimer.current = setTimeout(() => {
        if (router.canGoBack()) router.back();
      }, 1000);
    }
  }

  const atGate = captureEnabled && !safeReturnActive && !!subjectId && !sent && consentRead?.status === 'ok' && !hasValidConsent(consentRead.state); // The words that are agreed to call these answers "Quick Signals", so the page explains the name there.
  const title = atGate ? 'Quick Signals' : 'What is it like right now?', where = [venue ? VENUE_LABELS[venue] : null, subjectName].filter(Boolean).join(' · ');
  // §10 re-ask: say WHY we are asking again — recent reports disagree — so it reads as a request to settle that, not a nudge.
  const subtitle = atGate ? 'Your short answers about what a place is like right now' : conflictReask
    ? `${where ? `${where} · ` : ''}Reports differ right now. What do you see?`
    : where || undefined;

  // ── Suppression / guards ────────────────────────────────────────────────
  let body: React.ReactNode;
  if (!captureEnabled) {
    body = <SuppressedNotice reason="disabled" />;
  } else if (safeReturnActive) {
    body = <SuppressedNotice reason="safe_return" />;
  } else if (!subjectId) {
    body = (
      <IntelNotice
        icon={MapPin}
        title="Open this from a place"
        body="Open the page of the place you’re at, then tap “Share a signal”."
      />
    );
  } else if (sent) {
    body = (
      <View style={{ gap: space.lg }}>
        <SentToast label="Thanks, it is sent" />
        <Text style={styles.thanksNote}>Kept private. It helps other travelers know what it is like there.</Text>
        {lastObservation ? (
          <SettingsButton
            label="Share what you saw"
            tone="ink"
            icon={Sparkles}
            onPress={() =>
              router.push({
                pathname: '/intel/moment' as any,
                params: {
                  observationId: lastObservation.id,
                  subjectId: subjectId ?? '',
                  subjectName: subjectName ?? '',
                  claimType: lastObservation.claimType,
                },
              })
            }
          />
        ) : null}
        <SettingsButton
          label="Done"
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)' as any))}
        />
      </View>
    );
  } else if (consentRead === undefined) {
    // Consent state still loading — show the private-location context, no prompts yet.
    body = <PrivateLocationBadge verified={verified} timeLabel={timeLabel} />;
  } else if (consentRead.status === 'unreadable') {
    // We could not find out. Not the consent gate (that would re-ask someone who
    // may have agreed), and not the prompts (the server would refuse them).
    body = (
      <IntelNotice
        testID="intel-consent-unreadable"
        title={consentRead.reason === 'not_configured' ? 'Not connected' : 'Couldn’t check your sharing setting'}
        body={consentRead.reason === 'not_configured'
          ? 'This version of the app isn’t connected to Rumazi, so nothing can be sent.'
          : 'We couldn’t reach Rumazi to see whether you agreed to share what places are like. In Settings this is called Intelligence Contributions. Nothing has been sent.'}
      >
        {consentRead.reason === 'not_configured' ? null : (
          <SettingsButton label="Try again" tone="ink" onPress={() => setConsentAttempt((n) => n + 1)} />
        )}
      </IntelNotice>
    );
  } else if (!hasValidConsent(consentRead.state)) {
    // First use (or after withdrawal): require explicit consent before any capture.
    body = (
      <IntelConsentGate
        disclosureVersion={consentRead.state.currentDisclosureVersion ?? null}
        onAllow={(state) => setConsentRead({ status: 'ok', state })}
        onNotNow={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)' as any))}
      />
    );
  } else {
    body = (
      <>
        <PrivateLocationBadge verified={verified} timeLabel={timeLabel} />

        {labelEligible ? (
          <View style={styles.partyBlock} testID="intel-party-size">
            <Text style={styles.partyPrompt}>{PARTY_SIZE_PROMPT}</Text>
            <OptionPills
              options={PARTY_SIZE_BUCKETS}
              onSelect={(v) => setPartySize((prev) => (prev === v ? null : (v as PartySizeBucket)))}
              selectedOption={partySize}
              labelFor={(v) => PARTY_SIZE_LABELS[v as PartySizeBucket]}
              testIDPrefix="intel-party"
            />
            <Text style={styles.partyHint}>
              Optional. It lets your report count toward how busy a place really is, never who you are with.
            </Text>
          </View>
        ) : null}

        <DisclosureControl value={disclosure} onChange={setDisclosure} />

        <View style={{ gap: space.xxxl }}>
          {venueQuestions.map((q, i) => (
            <PromptBlock
              key={q.id}
              subjectId={subjectId}
              question={q}
              lead={i === 0}
              visibility={DEFAULT_VISIBILITY}
              zoneId={zoneId}
              partySize={partySize ?? undefined}
              commercialDisclosure={disclosure ?? undefined}
              onSent={handleSent}
            />
          ))}
        </View>

        {/* A "More … signals soon" row of chips that did nothing sat here: it
            listed §6 topics with no question wired yet. Removed rather than
            advertise signals nobody can send. */}

        <Text style={styles.privacyFootnote}>
          You send answers from these lists, no text of your own. Your name is never shown with them, and your exact location is never shared. They count toward what others see about this place.
        </Text>
      </>
    );
  }

  const footer =
    venue && trailEnabled && subjectId && !sent ? (
      <SettingsButton
        label="Leaving soon? Where next?"
        tone="ink"
        icon={Signpost}
        onPress={() =>
          router.push({
            pathname: '/intel/trail' as any,
            params: { subjectId, subjectName: subjectName ?? '', venue },
          })
        }
      />
    ) : undefined;

  return (
    <IntelModalScaffold title={title} subtitle={subtitle} footer={footer}>
      {body}
    </IntelModalScaffold>
  );
}

const styles = StyleSheet.create({
  thanksNote: { fontSize: 18, lineHeight: 26, letterSpacing: -0.25, color: brand.secondary, marginBottom: space.md },
  partyBlock: { gap: 10 },
  partyPrompt: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  partyHint: { fontSize: 14, lineHeight: 20, letterSpacing: -0.1, color: brand.secondary },
  privacyFootnote: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
});
