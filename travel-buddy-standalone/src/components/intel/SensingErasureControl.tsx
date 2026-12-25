import React from 'react';
import { Alert } from 'react-native';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../../services/discoveryViewerScope.ts';
import { eraseRecentSensingContributions, isSensingErasurePending, onSensingErasureChange } from '../../services/sensing/sensingErasure.ts';
import { FieldHint, SettingsRow } from '../settings/SettingsUI.tsx'; import { tr } from '../../i18n/index.ts';

/** Separate explicit device erasure; ordinary consent withdrawal never calls it. */
export function SensingErasureControl() {
  const owner = React.useRef(currentDiscoveryScope()).current;
  const alive = React.useRef(true);
  const running = React.useRef(false);
  const [busy, setBusy] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{ failed: boolean; text: string } | null>(null);
  const current = () => alive.current && isCurrentDiscoveryScope(owner);
  React.useEffect(() => {
    alive.current = true;
    const refresh = () => { void isSensingErasurePending().then(value => { if (current()) setPending(value); }); };
    const unsubscribe = onSensingErasureChange(refresh); refresh();
    return () => { alive.current = false; unsubscribe(); };
  }, [owner]);
  const erase = async () => {
    if (!current() || running.current) return;
    running.current = true; setBusy(true); setFeedback(null);
    const result = await eraseRecentSensingContributions();
    running.current = false;
    if (!current()) return;
    setBusy(false);
    setFeedback(result.ok
      ? { failed: false, text: result.nothingStored ? tr('intel.noRecentContributionsWereStoredFrom') : tr('intel.recentContributionsFromDeviceWereRemoved') }
      : { failed: true, text: tr('intel.deletionCouldNotConfirmedAreaSensing') });
  };
  return <>
    <SettingsRow title={busy ? tr('intel.deletingRecentContributions') : pending ? tr('intel.retryDeletingContributions') : tr('intel.deleteRecentContributions')}
      subtitle={tr('intel.removeLast72HoursContributionsFromDevice')}
      disabled={busy} chevron={false} testID="sensing-erase-recent"
      onPress={() => Alert.alert(tr('intel.deleteRecentContributions2'), tr('intel.thisRemovesRecentAreaSensingContributions'), [
        { text: tr('common.cancel'), style: 'cancel' }, { text: tr('common.delete'), style: 'destructive', onPress: () => { void erase(); } },
      ])} />
    {pending && !busy ? <FieldHint inRow>{tr('intel.areaSensingPausedDeviceUntilDeletion')}</FieldHint> : null}
    {feedback ? <FieldHint inRow tone={feedback.failed ? 'error' : undefined}>{feedback.text}</FieldHint> : null}
  </>;
}
