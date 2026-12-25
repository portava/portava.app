import React from 'react';
import { SettingsSection, ToggleRow, SettingsRow, FieldHint } from '../settings/SettingsUI.tsx';
import {
  ACOUSTIC_PERMISSION_DENIED,
  getAcousticSensingPermissionSnapshot,
  onAcousticSensingPermissionChange,
  readAcousticSensingPermission,
  requestAcousticSensingPermission,
  withdrawAcousticSensingPermission,
  type AcousticPermissionSnapshot,
} from '../../services/sensing/acousticSensingPermission.ts';
import {
  acousticCaptureAllowed,
} from '../../lib/sensing/acousticPermission.ts'; import { tr } from '../../i18n/index.ts';

export function AcousticSensingSection({ captureAllowed }: { captureAllowed: boolean }) {
  // §4.1's SEPARATE acoustic permission. Not the call/video microphone: its own
  // scope, its own storage key, its own switch, and off until this row is used.
  const [acoustic, setAcoustic] = React.useState<AcousticPermissionSnapshot | undefined>(undefined);
  const acousticAlive = React.useRef(false);
  const acousticGrantAllowed = React.useRef(false);
  React.useLayoutEffect(() => {
    acousticGrantAllowed.current = captureAllowed;
    return () => { acousticGrantAllowed.current = false; };
  }, [captureAllowed]);
  React.useEffect(() => {
    let alive = true;
    acousticAlive.current = true;
    const revision = getAcousticSensingPermissionSnapshot().revision;
    const unsubscribe = onAcousticSensingPermissionChange((state) => { if (alive) setAcoustic(state); });
    readAcousticSensingPermission()
      .then((permission) => {
        const state = getAcousticSensingPermissionSnapshot();
        if (alive && state.revision === revision) setAcoustic({ ...state, permission });
      })
      .catch(() => {
        const state = getAcousticSensingPermissionSnapshot();
        if (alive && state.revision === revision) setAcoustic({ ...state, permission: ACOUSTIC_PERMISSION_DENIED });
      });
    return () => { alive = false; acousticAlive.current = false; unsubscribe(); };
  }, []);
  const acousticOn = acousticCaptureAllowed(acoustic?.permission);
  const acousticPending = acoustic?.persistence === 'pending';
  const acousticPurposeOn = acoustic?.permission.granted === true || (acousticPending && acoustic.intent === 'grant');
  const toggleAcoustic = React.useCallback(async (v: boolean) => {
    if (!acousticAlive.current || (v && !acousticGrantAllowed.current)) return;
    if (v) await requestAcousticSensingPermission();
    else await withdrawAcousticSensingPermission();
  }, []);

  return (
      <SettingsSection
        title={tr('intel.soundLevelSensing')}
        subtitle={tr('intel.separateFromMicrophoneUsedCallsVideo')}
      >
        <ToggleRow
          title={tr('intel.useCoarseSoundLevel')}
          subtitle={
            acousticOn
              ? tr('intel.onPortavaTakesCoarseLoudnessRhythmReading')
              : acousticPurposeOn
                ? acousticPending ? tr('intel.waitingExplicitMicrophoneChoiceSaved') : tr('intel.purposePermissionButOsMicrophonePermission')
                : tr('intel.offSoundLevelSensingGrantingMicrophone')
          }
          value={acousticPurposeOn}
          onValueChange={toggleAcoustic}
          disabled={acoustic === undefined || (!acousticPurposeOn && (!captureAllowed || acousticPending))}
        />
        {acousticPending ? <FieldHint inRow>{tr('intel.updatingSoundLevelPermission')}</FieldHint> : null}
        {acoustic?.persistence === 'failed' ? (
          <FieldHint inRow tone="error">
            {acoustic.intent === 'withdraw'
              ? tr('intel.soundLevelPermissionOffRunButCouldnt')
              : tr('intel.couldntSaveSoundLevelGrantSoundLevel')}
          </FieldHint>
        ) : null}
        {acoustic?.persistence === 'failed' && acoustic.intent === 'withdraw' ? (
          <SettingsRow title={tr('intel.retrySavingWithdrawal')} onPress={() => { void toggleAcoustic(false); }} chevron={false} />
        ) : null}
        <FieldHint inRow>
          {tr('intel.soundLevelSensingUsesTemporaryMicrophone')}
        </FieldHint>
      </SettingsSection>
  );
}
