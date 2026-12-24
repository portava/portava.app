/**
 * A settings page whose saved values could not be read. The empty form in its
 * place looked like "nothing saved", and its Save button never came on.
 */
import React from 'react';
import { SettingsScreen } from './SettingsUI.tsx';
import { ErrorState } from '../ui/ErrorState.tsx'; import { tr } from '../../i18n/index.ts';

export function SettingsLoadFailed({ title, onRetry }: { title: string; onRetry: () => void }) {
  return (
    <SettingsScreen title={title}>
      <ErrorState message={tr('settings.thisPageCouldNotLoadedNothingSaved')} onRetry={onRetry} />
    </SettingsScreen>
  );
}
