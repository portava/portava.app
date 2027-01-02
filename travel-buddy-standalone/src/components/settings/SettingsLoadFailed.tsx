/**
 * A settings page whose saved values could not be read. The empty form in its
 * place looked like "nothing saved", and its Save button never came on.
 */
import React from 'react';
import { SettingsScreen, SettingsState } from './SettingsUI.tsx';
import { ErrorState } from '../ui/ErrorState.tsx';

export function SettingsLoadFailed({ title, onRetry }: { title: string; onRetry: () => void }) {
  return (
    <SettingsScreen title={title}>
      <SettingsState><ErrorState message="This page could not be loaded. Nothing you saved was changed." onRetry={onRetry} /></SettingsState>
    </SettingsScreen>
  );
}
