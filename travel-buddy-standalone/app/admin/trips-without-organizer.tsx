/** Trips whose organizer deleted the account. The team can ask somebody on the trip to take it over. */
import React from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AdminHeader, AdminLoading, adminStyles as a } from '../../src/components/admin/AdminConsoleParts.tsx';
import { LeftBehindList } from '../../src/components/admin/LeftBehindList.tsx';
import { useSession } from '../../src/context/SessionContext.tsx';
import { usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin.ts';

export default function TripsWithoutOrganizerScreen() {
  const pending = useRequireAdmin(), { isAuthed, role } = useSession(), scope = usePrivateSurfaceKey(), insets = useSafeAreaInsets();
  return <View style={[a.screen, { paddingTop: insets.top }]}>
    <AdminHeader title="Trips without an organizer" subtitle="Their organizer deleted the account" />
    {pending ? <AdminLoading /> : isAuthed && role === 'admin' ? <LeftBehindList key={scope} kind="trip" /> : null}
  </View>;
}
