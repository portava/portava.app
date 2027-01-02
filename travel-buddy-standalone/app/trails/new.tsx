/**
 * Start a Discovery Trail (owner decision 2026-10-04). The behaviour is
 * TrailCreateForm's; a created Trail opens in place of this screen.
 *
 * Lead ruling D-66: POST /api/v1/discovery/trails refuses every proposal while
 * `trail_creation_enabled` is off (it is off in production, 2026-10-22). The
 * traveller filled the whole form before learning that, so with the flag off
 * the screen says so up front instead of offering the form.
 */
import React from 'react';
import { Route as RouteIcon } from 'lucide-react-native';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';

import { PageProblem } from '../../src/components/place/PageProblem.tsx'; import { PhotoPageLoading } from '../../src/components/place/PhotoPage.tsx';
import { firstParam } from '../../src/lib/routeParams.ts';
import { TrailCreateForm } from '../../src/features/discovery/trails/TrailCreateForm.tsx';
import { useFeatureFlags } from '../../src/context/FeatureFlagsContext.tsx';

export default function NewTrailScreen() {
  const params = useLocalSearchParams<{ destination?: string | string[] }>();
  const { isEnabled, loading } = useFeatureFlags();
  const back = () => returnToPreviousScreen('/trails');
  if (loading) return <PhotoPageLoading name="Start a Trail" onBack={back} share={0.4} testID="trail-create-flags-loading" />;
  if (!isEnabled('trail_creation_enabled')) return <PageProblem name="Start a Trail" icon={RouteIcon} words="Starting a Trail isn't available yet." onBack={back} testID="trail-create-off" />;
  return (
    <TrailCreateForm
      initialDestination={firstParam(params.destination) ?? null} onBack={back}
      onCreated={(trail) => router.replace(`/trails/${encodeURIComponent(trail.id)}` as never)}
    />
  );
}
