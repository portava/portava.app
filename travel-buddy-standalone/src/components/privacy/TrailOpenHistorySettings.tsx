import React, { useEffect } from 'react';
import { useTrailHistory } from '../../context/TrailHistoryContext.tsx';
import { SettingsDivider, SettingsRow, SettingsSection, ToggleRow } from '../settings/SettingsUI.tsx'; import { tr } from '../../i18n/index.ts';

export function TrailOpenHistorySettings() {
  const { preference, busy, error, update } = useTrailHistory();
  useEffect(() => { void update('get'); },[update]);
  return <SettingsSection title={tr('gems.trailOpenHistory')} subtitle={tr('gems.ifTurnPortavaRemembersWhichTrailsOpen')}>
    {preference ? <>
      <ToggleRow title={tr('gems.rememberTrailsIOpen')} value={preference.enabled}
        disabled={busy || (!preference.available && !preference.enabled)}
        subtitle={!preference.available ? tr('gems.collectionIsCurrentlyOff') : undefined}
        onValueChange={on => { void update(on ? 'enable' : 'pause'); }} switchTestID="trail-history-switch" />
      <SettingsDivider />
      <SettingsRow title={tr('gems.clearTrailHistory')} chevron={false} onPress={!busy ? () => { void update('clear'); } : undefined}
        subtitle={preference.hasHistory ? undefined : tr('gems.noSavedTrailOpens')} />
    </> : <SettingsRow title={error ? tr('gems.retryTrailHistorySettings') : tr('gems.loadingTrailHistorySettings')}
      chevron={false} onPress={error ? () => { void update('get'); } : undefined} />}
  </SettingsSection>;
}
