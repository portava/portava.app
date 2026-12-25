/**
 * SensingConsentSection — OD-MAP-6's three separate passive-sensing consents as
 * three switches, each OFF until the person turns it on, each revocable here.
 *
 * Every switch shows the four things the lead's Q-L20 ruling requires, in plain
 * words: what is captured, where it goes, who sees it, how to turn it off
 * (lib/sensing/consentSplit.ts — the draft is pending legal review).
 *
 * Rules this section holds:
 *   - A consent that could not be READ is shown as "couldn't load", with a retry,
 *     and its switch cannot be moved — never as "off".
 *   - Turning ON needs the feature to be available server-side AND this build to
 *     have the words the server has in force. Turning OFF is always possible:
 *     revocable means revocable.
 *   - A switch shows what the SERVER recorded after the change; a failed change
 *     leaves the switch where it was and says so.
 *   - Each later consent says it has an effect only while the earlier ones are on,
 *     and shows whether it is in effect now.
 */
import React from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { areaLocationAccess } from '../../services/sensing/deviceSensorSources.ts';
import { AcousticSensingSection } from './AcousticSensingSection.tsx';
import { SensingErasureControl } from './SensingErasureControl.tsx';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../../services/discoveryViewerScope.ts';
import { SettingsSection, ToggleRow, SettingsRow, FieldHint } from '../settings/SettingsUI.tsx';
import { SENSING_CONSENT_SCOPES, wordsFor, type SensingConsentScope } from '../../lib/sensing/consentSplit.ts';
import {
  readSensingConsent,
  setSensingConsent,
  type SensingConsentRead,
  type SensingConsentState,
} from '../../services/sensingConsent.ts'; import { tr, joinSentences } from '../../i18n/index.ts';

function subtitleFor(scope: SensingConsentScope, state: SensingConsentState): string {
  const c = state.consents[scope];
  const words = wordsFor(scope, c.currentVersion);
  if (!words) return tr('intel.theWordsSettingCantShownVersionApp');
  const status = c.granted
    ? c.current
      ? c.effective ? tr('intel.statusOn') : tr('intel.onButNotEffectUntilSettingsAbove')
      : tr('intel.onUnderOlderWordsTurnOffAgain')
    : tr('intel.statusOff');
  return joinSentences(status, words.what, words.where, words.who, words.needs, words.off);
}

function AreaLocationRow() {
  const [access, setAccess] = React.useState<Awaited<ReturnType<typeof areaLocationAccess>> | null>(null);
  const [settingsError, setSettingsError] = React.useState(false);
  const mounted = React.useRef(false);
  React.useEffect(() => {
    mounted.current = true;
    let revision = 0;
    async function refresh() {
      const version = ++revision;
      const result = await areaLocationAccess();
      if (mounted.current && version === revision) setAccess(result);
    }
    void refresh();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { mounted.current = false; subscription.remove(); };
  }, []);
  if (Platform.OS === 'web' || !access || access === 'granted') return null;
  if (access === 'unavailable') return <FieldHint inRow>{tr('intel.locationUnavailableDevicePortavaCant')}</FieldHint>;
  const press = async () => {
    setSettingsError(false);
    if (access === 'settings') {
      try { await Linking.openSettings(); } catch { if (mounted.current) setSettingsError(true); }
    } else {
      const result = await areaLocationAccess(true);
      if (mounted.current) setAccess(result);
    }
  };
  return <>
    <SettingsRow title={access === 'settings' ? tr('intel.openLocationSettings') : tr('intel.allowLocationWhileUsingPortava')}
      subtitle={tr('intel.areaSensingNeedsForegroundLocationIdentify')}
      onPress={() => { void press(); }} testID="sensing-location-access" />
    {settingsError && <FieldHint inRow tone="error">{tr('intel.openDeviceSettingsChangePortavasLocation')}</FieldHint>}
  </>;
}

export function SensingConsentSection() {
  const epoch = useInputAccountEpoch();
  return <SensingConsentSectionForOwner key={epoch} />;
}

function SensingConsentSectionForOwner() {
  const owner = React.useRef(currentDiscoveryScope()).current;
  const mounted = React.useRef(true);
  const saving = React.useRef(false);
  React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const current = () => mounted.current && isCurrentDiscoveryScope(owner);
  const [read, setRead] = React.useState<SensingConsentRead | undefined>(undefined);
  const [attempt, setAttempt] = React.useState(0);
  const [busy, setBusy] = React.useState<SensingConsentScope | null>(null);
  const [writeFailed, setWriteFailed] = React.useState<string | null>(null);

  React.useEffect(() => {
    let alive = true;
    setRead(undefined);
    void readSensingConsent().then((r) => { if (alive) setRead(r); });
    return () => { alive = false; };
  }, [attempt]);

  const state = read?.status === 'ok' ? read.state : null;

  const toggle = React.useCallback(async (scope: SensingConsentScope, next: boolean) => {
    if (!state || saving.current || !current()) return;
    saving.current = true;
    setBusy(scope);
    setWriteFailed(null);
    let out: Awaited<ReturnType<typeof setSensingConsent>>;
    try { out = await setSensingConsent(scope, next, state.consents[scope].currentVersion); }
    catch { out = { ok: false, reason: 'failed' }; }
    saving.current = false;
    if (!current()) return;
    setBusy(null);
    if (!out.ok) {
      setWriteFailed(
        out.reason === 'words_unavailable'
          ? tr('intel.thisVersionAppCantShowCurrentWords')
          : out.reason === 'refused'
            ? tr('intel.thatSettingCantTurnedRightNowNothing')
            : !next ? tr('intel.couldntConfirmWithdrawalServerAffected') : tr('intel.couldntSaveChangeSettingUnchangedPlease'),
      );
      return;
    }
    if (out.state) setRead({ status: 'ok', state: out.state });
    else setAttempt((n) => n + 1); // saved, but the read-back failed: load it again rather than guess
  }, [state]);

  return (
    <>
    <SettingsSection
      title={tr('intel.areaSensing')}
      subtitle={tr('intel.threeSeparateChoicesEachOffUntilTurn')}
    >
      {read === undefined ? (
        <FieldHint inRow>{tr('common.loading')}</FieldHint>
      ) : !state ? (
        <>
          <FieldHint inRow tone="error">{tr('intel.couldntLoadTheseSettingsSoTheyCant')}</FieldHint>
          <SettingsRow title={tr('common.tryAgain')} onPress={() => setAttempt((n) => n + 1)} chevron={false} testID="sensing-consent-retry" />
        </>
      ) : (
        SENSING_CONSENT_SCOPES.map((scope) => {
          const c = state.consents[scope];
          const canTurnOn = state.available && wordsFor(scope, c.currentVersion) !== null;
          return (
            <ToggleRow
              key={scope}
              title={wordsFor(scope, c.currentVersion)?.title ?? SCOPE_NAME[scope]}
              subtitle={subtitleFor(scope, state)}
              value={c.granted}
              onValueChange={(v) => { void toggle(scope, v); }}
              // OFF is always reachable; ON only when the feature is available and the words are known.
              disabled={busy !== null || (!c.granted && !canTurnOn)}
              switchTestID={`sensing-consent-${scope}`}
            />
          );
        })
      )}
      {state && !state.available ? (
        <FieldHint inRow>{tr('intel.areaSensingIsntAvailableYetSoThese')}</FieldHint>
      ) : null}
      {state?.localWithdrawalPending?.length ? <FieldHint inRow tone="error">{tr('intel.aWithdrawalWaitingSavedAffectedSensing')}</FieldHint> : null}
      {writeFailed ? <FieldHint inRow tone="error">{writeFailed}</FieldHint> : null}
      {state?.available && state.consents.capture.effective && <AreaLocationRow />}
      <SensingErasureControl />
    </SettingsSection>
    <AcousticSensingSection captureAllowed={state?.available === true && state.consents.capture.effective} />
    </>
  );
}

/** The name of a switch whose words this version of the app does not have. */
const SCOPE_NAME: Record<SensingConsentScope, string> = { capture: tr('intel.scopeCapture'), upload: tr('intel.scopeUpload'), surface: tr('intel.scopeSurface') };
