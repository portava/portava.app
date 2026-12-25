/**
 * Settings → Live intel prompts — the prompt-pause controls.
 *
 * The spec requires the traveler can silence Intelligence Gathering capture
 * prompts at three scopes: for this session, per venue category, or permanently.
 * These controls never touch what has already been shared — they only stop the
 * app from proactively asking. Explicitly tapping "Share a signal" still works.
 *
 * When `intel_capture_quick_signal` is off the whole feature is inert; the
 * screen says so rather than pretending the toggles do anything.
 */
import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import {
  SettingsScreen,
  SettingsSection,
  SettingsDivider,
  ToggleRow,
  SettingsRow,
  FieldHint,
} from '../../src/components/settings/SettingsUI';
import { PP } from '../../src/theme/passportTokens';
import { SensingConsentSection } from '../../src/components/intel/SensingConsentSection';
import { useIntelPrompts } from '../../src/hooks/useIntelPrompts';
import { VENUE_CATEGORIES, VENUE_LABELS } from '../../src/lib/intel/contracts';
import { isCategoryPaused } from '../../src/lib/intel/promptPauseStorage';
import { readIntelConsent, setIntelConsent, hasValidConsent, type IntelConsentRead, type IntelConsentState } from '../../src/services/intelConsent';
import { disclosureFor, needsReconsent } from '../../src/lib/sensing/consentDisclosure';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest';
import { onDiscoveryScopeChange } from '../../src/services/discoveryViewerScope'; import { tr } from '../../src/i18n/index.ts';
export default function IntelPromptsSettingsScreen() {
  const {
    captureEnabled,
    pauseState,
    sessionPaused,
    pauseSession,
    resumeSession,
    pauseAll,
    pauseCategory,
    resumeEverything,
  } = useIntelPrompts();

  // D4 Intelligence Contributions consent — a persistent, separate control. The
  // server is authoritative; this row reflects and updates that state.
  //
  // An UNREADABLE consent is shown as one, with a retry, and the switch is
  // disabled. It used to read as `null` — rendered "Off", with copy telling the
  // person to UPDATE THE APP (no version → no words), and a live switch whose
  // "on" re-stamped a consent they may already have given.
  const [consentRead, setConsentRead] = React.useState<IntelConsentRead | undefined>(undefined);
  const [consentAttempt, setConsentAttempt] = React.useState(0);
  // Withdrawal stops local contributions immediately; failed synchronization
  // stays visible and retryable rather than restoring the prior permission.
  const [consentWriteFailed, setConsentWriteFailed] = React.useState(false);
  const [consentWriting, setConsentWriting] = React.useState(false);
  const loadedOwner = React.useRef<MessagingOwnerRequest | null>(null);
  const writePending = React.useRef(false);
  React.useEffect(() => onDiscoveryScopeChange(() => setConsentAttempt(n => n + 1)), []);
  React.useEffect(() => {
    let alive = true;
    setConsentRead(undefined);
    setConsentWriteFailed(false);
    setConsentWriting(false);
    writePending.current = false;
    const owner = captureMessagingOwnerRequest();
    loadedOwner.current = owner;
    if (!owner?.isCurrent()) { setConsentRead({ status: 'unreadable', reason: 'network' }); return; }
    readIntelConsent(owner)
      .then((r) => { if (alive && owner.isCurrent()) setConsentRead(r); })
      .catch(() => { if (alive) setConsentRead({ status: 'unreadable', reason: 'network' }); });
    return () => { alive = false; if (loadedOwner.current === owner) loadedOwner.current = null; };
  }, [consentAttempt]);
  const consent: IntelConsentState | undefined = consentRead?.status === 'ok' && loadedOwner.current?.isCurrent() ? consentRead.state : undefined;
  const consentUnreadable = consentRead?.status === 'unreadable';
  const consentOn = hasValidConsent(consent);
  const withdrawalPending = consent?.localWithdrawalPending && consent.enabled;
  // The words shown are the words of a VERSION: what the person agreed to when
  // on, what a grant would record when off. A version this build has no text
  // for offers no grant — it never shows older words (lib/sensing/consentDisclosure).
  const recorded = disclosureFor(consent?.consentVersion);
  const offered = disclosureFor(consent?.currentDisclosureVersion);
  const reconsent = needsReconsent(consent);
  const toggleConsent = React.useCallback(async (v: boolean) => {
    const owner = loadedOwner.current;
    if (writePending.current || !owner?.isCurrent()) { if (!owner?.isCurrent()) setConsentAttempt(n => n + 1); return; }
    setConsentWriteFailed(false);
    writePending.current = true;
    setConsentWriting(true);
    if (!v && consent) setConsentRead({ status: 'ok', state: { ...consent, localWithdrawalPending: true } });
    const next = await setIntelConsent(v, v ? offered?.version : undefined);
    if (!owner.isCurrent() || loadedOwner.current !== owner) return;
    writePending.current = false;
    setConsentWriting(false);
    if (next) setConsentRead({ status: 'ok', state: next });
    else setConsentWriteFailed(true);
  }, [offered, consent]);


  return (
    <SettingsScreen title={tr('settings.liveIntelPrompts')} subtitle={tr('settings.whenWeMayAskShareSignal')}>
      <SettingsSection
        title={tr('settings.intelligenceContributions')}
        subtitle={tr('settings.letQuickSignalsHelpBuildAggregatedLive')}
      >
        <ToggleRow
          title={tr('settings.contributeLivePlaceIntelligence')}
          subtitle={
            consentUnreadable
              ? tr('settings.couldntLoadSettingSoCantChangedRight')
              : withdrawalPending
              ? tr('settings.offDeviceWithdrawalStillNeedsReachServer')
              : consentOn
              ? (reconsent ? tr('settings.onTermsHaveChangedSinceAgreedTurn', { summary: recorded?.summary ?? offered?.summary ?? tr('settings.yourSignalsCountTowardAggregatedIntelligence') }) : tr('settings.on', { summary: recorded?.summary ?? offered?.summary ?? tr('settings.yourSignalsCountTowardAggregatedIntelligence') })

)
              : offered
                ? tr('settings.offSignalsWontContributeCaptureStays', { summary: offered.summary })
                : tr('settings.offTermsContributingCantShownVersion')
          }
          value={consentOn}
          onValueChange={toggleConsent}
          disabled={consentWriting || withdrawalPending || consent === undefined || (!consentOn && !offered)}
          switchTestID="intel-consent-switch"
        />
        {consentUnreadable ? (
          <SettingsRow
            title={tr('common.tryAgain')}
            subtitle={consentRead?.status === 'unreadable' && consentRead.reason === 'not_configured' ? tr('settings.thisBuildNotConnectedPortava') : undefined}
            onPress={() => setConsentAttempt((n) => n + 1)}
            chevron={false}
            testID="intel-consent-retry"
          />
        ) : null}
        {withdrawalPending ? (
          <SettingsRow title={tr('settings.retryWithdrawal')} disabled={consentWriting} onPress={() => { if (!consentWriting) void toggleConsent(false); }} chevron={false} testID="intel-withdrawal-retry" />
        ) : null}
        {consentWriteFailed && !withdrawalPending ? (
          <FieldHint inRow tone="error">{tr('settings.couldntSaveChangePleaseTryAgain')}</FieldHint>
        ) : null}
      </SettingsSection>

      {/*
        OD-MAP-6: passive area sensing has THREE separate, revocable consents —
        capture on this phone, upload of contributions, and showing combined
        results to others — none bundled with the Quick Signals consent above.
      */}
      <SensingConsentSection />

      {!captureEnabled ? (
        <View style={styles.offNote}>
          <Text style={styles.offNoteText}>
            {tr('settings.liveIntelCaptureCurrentlyTurnedOffSo')
}
          </Text>
        </View>
      ) : null}

      <SettingsSection title={tr('settings.quickPause')} subtitle={tr('settings.silencePromptsWithoutChangingAnything')}>
        <ToggleRow
          title={tr('settings.pauseForThisSession')}
          subtitle={tr('settings.stopsPromptsUntilNextReopenApp')}
          value={sessionPaused}
          onValueChange={(v) => (v ? pauseSession() : resumeSession())}
        />
        <SettingsDivider />
        <ToggleRow
          title={tr('settings.pauseAllPrompts')}
          subtitle={tr('settings.noCapturePromptsAnywhereUntilTurnBack')}
          value={pauseState.pausedAll}
          onValueChange={pauseAll}
        />
      </SettingsSection>

      <SettingsSection title={tr('settings.pauseByPlaceType')} subtitle={tr('settings.keepPromptsWhereLikeThemMuteRest')}>
        {VENUE_CATEGORIES.map((cat, i) => (
          <React.Fragment key={cat}>
            {i > 0 ? <SettingsDivider /> : null}
            <ToggleRow
              title={VENUE_LABELS[cat]}
              value={isCategoryPaused(pauseState, cat)}
              onValueChange={(v) => pauseCategory(cat, v)}
              disabled={pauseState.pausedAll}
            />
          </React.Fragment>
        ))}
        <SettingsDivider />
        <ToggleRow
          title={tr('settings.everywhereElse')}
          subtitle={tr('settings.promptsNotTiedSpecificPlaceType')}
          value={isCategoryPaused(pauseState, 'general')}
          onValueChange={(v) => pauseCategory('general', v)}
          disabled={pauseState.pausedAll}
        />
      </SettingsSection>

      <SettingsSection title={tr('common.reset')}>
        <SettingsRow
          title={tr('settings.resumeAllPrompts')}
          subtitle={tr('settings.clearsEveryPauseAboveSessionPause')}
          onPress={resumeEverything}
          danger
          chevron={false}
        />
      </SettingsSection>

      <Text style={styles.footnote}>
        {tr('settings.pausingOnlyStopsAppFromAskingCan')
}
      </Text>
    </SettingsScreen>
  );
}

const styles = StyleSheet.create({
  offNote: {
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: PP.borderLight,
    backgroundColor: '#FFFDF7',
  },
  offNoteText: { fontSize: 13, lineHeight: 19, color: PP.inkMuted },
  footnote: { fontSize: 12, lineHeight: 17, color: PP.inkMuted, paddingHorizontal: 4 },
});
