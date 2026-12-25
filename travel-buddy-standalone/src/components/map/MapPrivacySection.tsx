import React from 'react';
import { Alert } from 'react-native';
import { useFocusEffect, router } from 'expo-router';
import { SettingsSection, SettingsRow, FieldHint, ToggleRow } from '../settings/SettingsUI.tsx';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../../services/discoveryViewerScope.ts';
import { readProtectedPlaces, readMapRouteConsent, removeProtectedPlace, setMapRouteConsent, type ProtectedPlace, type RouteFlowConsent, type ProtectedCategory } from '../../services/mapPrivacy.ts'; import { tr, joinSentences } from '../../i18n/index.ts';
export function MapPrivacySection() { const epoch = useInputAccountEpoch(); return <Controls key={epoch} />; }
function Controls() {
  const owner = React.useRef(currentDiscoveryScope()).current;
  const alive = React.useRef(true); const changing = React.useRef(false);
  const [places, setPlaces] = React.useState<ProtectedPlace[] | null>(null);
  const [consent, setConsent] = React.useState<RouteFlowConsent | null>(null);
  const [busy, setBusy] = React.useState(false); const [failure, setFailure] = React.useState<string | null>(null); const [attempt, setAttempt] = React.useState(0);
  const current = () => alive.current && isCurrentDiscoveryScope(owner);
  useFocusEffect(React.useCallback(() => { setAttempt(value => value + 1); }, []));
  React.useEffect(() => { alive.current = true; let live = true; setFailure(null);
    void Promise.allSettled([readProtectedPlaces(), readMapRouteConsent()]).then(([areas, route]) => {
      if (!live || !current()) return;
      if (areas.status === 'fulfilled') setPlaces(areas.value);
      if (route.status === 'fulfilled') setConsent(route.value);
      if (areas.status === 'rejected' || route.status === 'rejected') setFailure(tr('map.someMapPrivacySettingsCouldNotRead'));
    });
    return () => { live = false; alive.current = false; };
  }, [attempt, owner]);
  const change = async (work: () => Promise<void>) => {
    if (!current() || changing.current) return; changing.current = true; setBusy(true); setFailure(null);
    try { await work(); if (current()) setAttempt(value => value + 1); }
    catch { if (current()) setFailure(tr('map.thisChangeCouldNotConfirmedRetryWhen')); }
    finally { changing.current = false; if (current()) setBusy(false); }
  };
  const words = consent?.disclosure;
  return <>
    <SettingsSection title={tr('map.protectedPlaces')} subtitle={tr('map.chooseAreaMapHomeWorkSchoolOnly')}>
      {places === null ? <FieldHint inRow>{tr('map.protectedPlacesHaveNotLoaded')}</FieldHint> : (['home', 'work', 'school'] as ProtectedCategory[]).map(category => {
        const saved = places.some(place => place.category === category);
        return <React.Fragment key={category}>
          <SettingsRow title={saved ? tr('map.areaProtected', { area: AREA_TEXT[category].name }) : AREA_TEXT[category].name} subtitle={saved ? tr('map.chooseADifferentArea') : tr('map.chooseAreaMap')} disabled={busy} onPress={() => router.push({ pathname: '/map', params: { protectArea: category } } as never)} />
          {saved ? <SettingsRow title={AREA_TEXT[category].remove} danger disabled={busy} onPress={() => Alert.alert(tr('map.removeProtection2'), tr('map.yourLocationRouteContributionsWillFollow'), [{ text: tr('common.cancel'), style: 'cancel' }, { text: tr('common.remove'), style: 'destructive', onPress: () => { void change(() => removeProtectedPlace(category)); } }])} /> : null}
        </React.Fragment>;
      })}
    </SettingsSection>
    <SettingsSection title={words?.title ?? tr('map.routeContributions')} subtitle={words ? joinSentences(words.what, words.who, words.retention, words.off) : tr('map.routeContributionsUnavailableUntilDisclosure')}>
      {consent ? <ToggleRow title={tr('map.contributeAreaRouteTrends')} value={consent.granted} disabled={busy || consent.withdrawalPending === true || (!consent.granted && (!consent.available || !words))} onValueChange={value => { if (!value) setConsent(previous => previous ? { ...previous, granted: false, current: false, withdrawalPending: true } : previous); void change(() => setMapRouteConsent(value, value ? words?.version : undefined)); }} switchTestID="map-route-flow-consent" /> : null}
      {consent?.withdrawalPending ? <SettingsRow title={tr('map.retryRouteWithdrawal')} disabled={busy} onPress={() => { void change(() => setMapRouteConsent(false)); }} /> : null}
      {failure ? <><FieldHint inRow tone="error">{failure}</FieldHint><SettingsRow title={tr('map.retryLoadingMapPrivacy')} onPress={() => setAttempt(value => value + 1)} /></> : null}
    </SettingsSection>
  </>;
}

/** Whole messages: beside "remove" the word takes another form in other languages. */
const AREA_TEXT: Record<ProtectedCategory, { name: string; remove: string }> = {
  home: { name: tr('map.areaHome'), remove: tr('map.removeHomeProtection') },
  work: { name: tr('map.areaWork'), remove: tr('map.removeWorkProtection') },
  school: { name: tr('map.areaSchool'), remove: tr('map.removeSchoolProtection') },
};
