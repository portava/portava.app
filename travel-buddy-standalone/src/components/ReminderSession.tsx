import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useSession } from '../context/SessionContext.tsx';
import { usePrivateSurfaceKey } from '../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { color, space } from '../theme/tokens.ts'; import { tr } from '../i18n/index.ts';

type Props = { children: (current: () => boolean) => React.ReactNode };

/** A retained reminder route may itself contain a private trip label. Never
 * remount its parameters or draft as a new viewer, even with the same uid. */
export function ReminderSession({ children }: Props) {
  const { loading } = useSession();
  return loading ? <ActivityIndicator /> : <OpenedReminder>{children}</OpenedReminder>;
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
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.lg }}>
      <Text accessibilityRole="alert" style={{ color: color.ink }}>{tr('ui.reopenRemindersFromCurrentAccount')}</Text>
      <Pressable accessibilityRole="button" onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)')} style={{ padding: space.lg }}>
        <Text style={{ color: color.signal }}>{tr('common.goBack')}</Text>
      </Pressable>
    </View>
  );
}
