/**
 * A switch whose change is still being saved. VoiceOver reads the UISwitch inside React Native's switch and not the
 * view around it, and only the name and the hint reach that UISwitch: `busy` in the state is said by TalkBack and by
 * nothing on iOS. So the hint says it as well, and the name stays what the switch is for.
 */
import React from 'react';
import { Switch, type SwitchProps } from 'react-native'; import { WebSwitchStyle, webSwitch } from './webSwitch.tsx';

export function SavingSwitch({ busy, accessibilityLabel, accessibilityState, accessibilityHint, ...rest }: SwitchProps & { accessibilityLabel: string; busy: boolean }) {
  return <><WebSwitchStyle /><Switch {...webSwitch} {...rest} accessibilityLabel={accessibilityLabel} accessibilityState={{ ...accessibilityState, busy }} accessibilityHint={busy ? 'Saving' : accessibilityHint} /></>;
}
