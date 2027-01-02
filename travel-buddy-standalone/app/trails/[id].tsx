/**
 * One Discovery Trail (owner decision 2026-10-04). The behaviour is
 * TrailDetailView's; this screen supplies the id and navigation.
 */
import React from 'react';
import { View, StyleSheet } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useIsFocused } from '@react-navigation/native';
import { useSession } from '../../src/context/SessionContext.tsx';

import { Route as RouteIcon } from 'lucide-react-native'; import { PageProblem } from '../../src/components/place/PageProblem.tsx';
import { firstParam } from '../../src/lib/routeParams.ts';
import { TrailDetailView } from '../../src/features/discovery/trails/TrailDetailView.tsx';
import { brand } from '../../src/theme/brand.ts';

export default function TrailScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const id = firstParam(params.id) ?? '';
  const focused = useIsFocused();
  const { userId } = useSession();
  return (
    <View style={s.root}>
      {id ? <TrailDetailView onBack={() => returnToPreviousScreen('/trails')} key={`${userId ?? 'guest'}:${id}`} trailId={id} visible={focused} onNavigate={(href) => router.push(href as never)} /> : <PageProblem name="Trail" icon={RouteIcon} words="This Trail couldn't be opened. The link names none." onBack={() => returnToPreviousScreen('/trails')} />}
    </View>
  );
}

const s = StyleSheet.create({ root: { flex: 1, backgroundColor: brand.paper } });
