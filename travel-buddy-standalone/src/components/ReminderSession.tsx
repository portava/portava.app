import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useSession } from '../context/SessionContext.tsx';
import { usePrivateSurfaceKey } from '../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { brand } from '../theme/brand.ts';
import { look } from './reminderLook.tsx';

type Props = { children: (current: () => boolean) => React.ReactNode };

/** A retained reminder route may itself contain a private trip label. Never
 * remount its parameters or draft as a new viewer, even with the same uid. */
export function ReminderSession({ children }: Props) {
  const { loading } = useSession();
  return loading ? <View style={[look.page, look.middle]}><ActivityIndicator size="large" color={brand.orange} /></View> : <OpenedReminder>{children}</OpenedReminder>;
}

function OpenedReminder({ children }: Props) {
  const { userId, configured, isAuthed } = useSession();
  const scope = usePrivateSurfaceKey();
  const [opened] = useState(() => ({ scope, owner: captureMessagingOwnerRequest() }));
  const allowed = configured && isAuthed && !!opened.owner && opened.owner.ownerId === userId
    && opened.scope === scope && opened.owner.isCurrent();
  const active = useRef(allowed);
  useLayoutEffect(() => {
    active.current = allowed;
    return () => { active.current = false; };
  }, [allowed]);
  const current = useCallback(() => active.current && !!opened.owner?.isCurrent(), [opened]);

  // Keep the existing sign-in prompts. Unmount an opened form on retirement.
  if (!configured || !isAuthed) return <React.Fragment key="signed-out">{children(current)}</React.Fragment>;
  if (allowed) return children(current);
  return (
    <View style={[look.page, look.middle]}>
      <Text accessibilityRole="alert" style={look.lead}>Reopen Reminders from your current account.</Text>
      <Pressable accessibilityRole="button" onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)')} style={({ pressed }) => [look.main, pressed && look.pressed]}>
        <Text style={look.mainText}>Go back</Text>
      </Pressable>
    </View>
  );
}
