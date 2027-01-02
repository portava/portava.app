/**
 * Says when this phone does not let the app show notifications, whatever is switched on below, and offers the one way
 * out: the phone's own question while it can still ask, its Settings after that. Shows nothing when they are allowed and
 * when the phone cannot say.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, StyleSheet, Text, View } from 'react-native';

import { getPermissionsAsync, requestPermissionsAsync } from '../../lib/safeNotifications.ts';
import { requestPushRegistration } from '../../services/pushTokenService.ts';
import { brand } from '../../theme/brand.ts';
import { space } from '../../theme/tokens.ts';
import { SmallButton } from '../ui/SmallButton.tsx';
import { SettingsSection } from './SettingsUI.tsx';

export function PhoneNotificationsNotice() {
  const [blocked, setBlocked] = useState<'ask' | 'settings' | null>(null);
  const [noSettings, setNoSettings] = useState(false);
  const mounted = useRef(true);

  const read = useCallback(async () => {
    const now = await getPermissionsAsync();
    if (mounted.current) setBlocked(now.granted !== false ? null : now.canAskAgain === false ? 'settings' : 'ask');
  }, []);

  useEffect(() => {
    mounted.current = true;
    void read();
    // Back from Settings, where the answer may have changed.
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') void read(); });
    return () => { mounted.current = false; sub.remove(); };
  }, [read]);

  const press = useCallback(async () => {
    if (blocked === 'settings') {
      try { await Linking.openSettings(); } catch { if (mounted.current) setNoSettings(true); }
      return;
    }
    if ((await requestPermissionsAsync()).granted) requestPushRegistration();
    await read();
  }, [blocked, read]);

  if (!blocked) return null;
  return (
    <SettingsSection title="This phone" subtitle="Notifications are off for this app on this phone. Until you allow them, you see alerts only inside the app, and reminders do not ring.">
      <View style={s.row}>
        <SmallButton label={blocked === 'settings' ? 'Open Settings' : 'Allow notifications'} onPress={() => { void press(); }} testID="phone-notifications-allow" />
        {noSettings ? <Text accessibilityRole="alert" style={s.text}>Settings could not be opened. Open them on your phone and look for this app.</Text> : null}
      </View>
    </SettingsSection>
  );
}

const s = StyleSheet.create({
  row: { padding: space.lg, gap: space.sm },
  text: { fontSize: 14, lineHeight: 19, color: brand.secondary },
});
