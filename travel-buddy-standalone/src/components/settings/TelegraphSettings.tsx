import React, { useCallback, useRef, useState } from 'react';
import { Pressable, Text } from 'react-native';
import { usePrivateFocusEffect } from '../../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { getTelegraphChatSettings, updateTelegraphChatSettings, type TelegraphChatSettings } from '../../services/telegraphChat.ts';
import { color, space } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

type Field = keyof TelegraphChatSettings;
type State = { settings: TelegraphChatSettings | null; status: 'loading' | 'ready' | 'saving' | 'failed' };
const loading: State = { settings: null, status: 'loading' };

/** Both settings pages use the same confirmed values and retry by reading only. */
export function useTelegraphSettings(viewer: string | null) {
  const [state, setState] = useState<State>(loading);
  const [attempt, setAttempt] = useState(0);
  const save = useRef<((key: Field, value: boolean) => void) | null>(null);
  usePrivateFocusEffect(useCallback(() => {
    const owner = captureMessagingOwnerRequest();
    const controller = new AbortController();
    const { signal } = controller;
    let pending = false;
    if (!owner || owner.ownerId !== viewer) {
      setState({settings: null, status: 'failed'});
      return () => {};
    }
    const context = { owner, signal };
    const settle = (settings: TelegraphChatSettings | null) => {
      if (signal.aborted) return;
      if (!owner.isCurrent()) settings = null;
      pending = false;
      setState({ settings, status: settings ? 'ready' : 'failed' });
      const persist = (key: Field, value: boolean) => {
        if (!settings || save.current !== persist || pending || signal.aborted
          || !owner.isCurrent() || settings[key] === value) return;
        pending = true;
        setState({settings, status:'saving'});
        void updateTelegraphChatSettings({[key]:value}, context, settle)
          .then(ok => { if (!ok) settle(null); }, () => settle(null));
      };
      save.current = settings ? persist : null;
    };
    setState(loading);
    getTelegraphChatSettings(context).then(settle, () => settle(null));
    return () => {
      controller.abort();
      save.current = null;
      setState(loading);
    };
  }, [viewer, attempt]));
  const status = state.status === 'failed' ? (
    <Pressable accessibilityRole="button" onPress={() => setAttempt(n => n + 1)} style={{paddingVertical:space.sm,paddingHorizontal:space.md}}>
      <Text accessibilityRole="alert" style={{color:color.ink}}>{tr('settings.chatUnconfirmed')}</Text>
      <Text style={{color:color.deep}}>{tr('settings.chatCheckAgain')}</Text>
    </Pressable>
  ) : state.status === 'ready' ? null : (
    <Text accessibilityLiveRegion="polite" style={{color:color.mute,paddingVertical:space.sm,paddingHorizontal:space.md}}>
      {state.status === 'saving' ? tr('settings.chatSaving') : tr('settings.chatChecking')}
    </Text>
  );
  // Capture the current handler. A retained press from another visit must
  // never find a new session's writer through a mutable ref.
  return { status, settings:state.settings, disabled:state.status !== 'ready', change:save.current };
}
