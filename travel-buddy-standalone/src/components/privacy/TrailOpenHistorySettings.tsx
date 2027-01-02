import React, { useEffect } from 'react';
import { useTrailHistory } from '../../context/TrailHistoryContext.tsx';
import { SettingsDivider, SettingsRow, SettingsSection, ToggleRow } from '../settings/SettingsUI.tsx';

export function TrailOpenHistorySettings() {
  const { preference, busy, error, update } = useTrailHistory();
  useEffect(() => { void update('get'); },[update]);
  return <SettingsSection title="Trail open history" subtitle="If you turn this on, Rumazi remembers which Trails you open for up to 30 days to improve your recommendations. You can pause or clear this history in Privacy Settings.">
    {preference ? <>
      <ToggleRow title="Remember Trails I open" value={preference.enabled}
        disabled={busy || (!preference.available && !preference.enabled)}
        subtitle={!preference.available ? 'Collection is currently off.' : undefined}
        onValueChange={on => { void update(on ? 'enable' : 'pause'); }} switchTestID="trail-history-switch" />
      <SettingsDivider />
      <SettingsRow title="Clear Trail history" chevron={false} onPress={!busy ? () => { void update('clear'); } : undefined}
        subtitle={preference.hasHistory ? undefined : 'No saved Trail opens.'} />
    </> : <SettingsRow title={error ? 'Retry Trail history settings' : 'Loading Trail history settings…'}
      chevron={false} onPress={error ? () => { void update('get'); } : undefined} />}
  </SettingsSection>;
}
