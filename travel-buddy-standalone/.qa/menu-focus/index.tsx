import { run } from './presses';
import React from 'react';
import { registerRootComponent } from 'expo';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { NavigationContainer, StackActions } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import Circle from '../../app/circle';
import BuddyProfile from '../../app/(rent-a-buddy)/buddy/[id]';
import BuddyHome from '../../app/(rent-a-buddy)/index';
import { CrewMapSection } from '../../src/features/trips/crew/CrewMapSection.tsx';
import { UserMiniProfileCard } from '../../src/components/interaction/UserMiniProfileCard.tsx';
import { MenuFocusScope } from '../../src/components/interaction/MenuFocusScope.tsx';
import { BlockedIdsProvider } from './stubs/context';
import { navRef } from './stubs/router';
import { people } from './stubs/people';
function Cards() {
  const title = React.useRef<Text>(null);
  return <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}><Text ref={title}>People nearby</Text>
    <MenuFocusScope order={people.map(p => p.id)} fallback={title}>{people.map(p => <UserMiniProfileCard key={p.id} userId={p.id} handle={p.handle} displayName={p.name} />)}</MenuFocusScope></ScrollView>;
}
const Btn = ({ n, on }: { n: string; on: () => void }) => <Pressable accessibilityRole="button" accessibilityLabel={n} onPress={on} style={{ padding: 8 }}><Text>{n}</Text></Pressable>;
const go = (name: string, params?: object) => navRef.navigate(name as never, params as never);
const LATER = 9000;
// Screens change by themselves after a delay, as a notification or deep link would do it.
const Bar = () => <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingTop: 54 }}>
  <Btn n="Leave later" on={() => setTimeout(() => go('Next'), LATER)} />
  <Btn n="Back later" on={() => setTimeout(() => navRef.goBack(), LATER)} /></View>;
const withBar = (S: React.ComponentType) => () => <View style={{ flex: 1, backgroundColor: '#fff' }}><Bar /><View style={{ flex: 1 }}><S /></View></View>;
const Menu = () => <SafeAreaView style={{ flex: 1, backgroundColor: '#fff' }}><Text accessibilityRole="header">Test menu</Text>
  {['Circle', 'Crew', 'Cards'].map(n => <Btn key={n} n={`Show ${n}`} on={() => go(n)} />)}
  {people.map(p => <Btn key={p.id} n={`Buddy ${p.name}`} on={() => go('Buddy', { id: p.id })} />)}
  {Object.keys(SCRIPTS).map(n => <Btn key={n} n={n} on={() => run(SCRIPTS[n])} />)}</SafeAreaView>;
const Next = () => <SafeAreaView style={{ flex: 1, backgroundColor: '#fff', padding: 16 }}><Text accessibilityRole="header" style={{ fontSize: 24 }}>Next screen</Text><Btn n="Next action" on={() => {}} /><Btn n="Go back" on={() => navRef.goBack()} /></SafeAreaView>;
const back = () => navRef.goBack();
const SCRIPTS: Record<string, [number, string | (() => void)][]> = {
  'Script rapid': [[0, () => go('Cards')], [2500, 'More options for Ana'], [150, 'Cancel'], [100, 'More options for Ana'], [150, 'Cancel'], [100, 'More options for Ana'],
    [900, 'Mute'], [1200, 'Mute'], [1300, 'More options for Ana'], [500, 'Cancel']],
  'Script repeat': [[0, () => go('Cards')], [2500, 'More options for Ana'], [900, 'Mute'], [1200, 'Mute'], [30, 'Mute'], [30, 'Mute'], [1300, 'More options for Ana'], [900, 'Restrict'], [1200, 'Restrict'], [1300, 'More options for Ben'], [900, 'Mute'], [1200, 'Mute']],
  'Script list': [[0, () => go('Circle')], [2500, 'More options for Ana'], [900, 'Report'], [1200, 'Spam'], [200, 'Submit report'], [4500, 'More options for Ben'], [900, 'Block'], [1500, 'Block']],
  'Control push': [[0, () => go('Buddy', { id: 'ben' })], [5000, () => go('Next')], [6000, back], [4000, () => go('Next')], [4000, () => { back(); setTimeout(() => navRef.dispatch(StackActions.replace('BuddyHome')), 20); }]],
  'Script fail away': [[0, () => go('Cards')], [2500, 'More options for Rolf'], [900, 'Mute'], [1500, 'Mute'], [1500, back]],
  'Script buddy away': [[0, () => go('Buddy', { id: 'sol' })], [2500, 'More options for Sol'], [900, 'Block'], [1500, 'Block'], [500, 'Close'], [2500, back]],
  'Script buddy covered': [[0, () => go('Buddy', { id: 'sol' })], [2500, 'More options for Sol'], [900, 'Block'], [1500, 'Block'], [500, 'Close'], [2500, () => go('Next')], [14000, back]],
};
const Stack = createNativeStackNavigator();
const S = { Circle: withBar(Circle), Crew: withBar(() => <ScrollView><CrewMapSection tripId="qa" /></ScrollView>), Cards: withBar(Cards), Buddy: withBar(BuddyProfile) };
function App() {
  return <SafeAreaProvider><BlockedIdsProvider><NavigationContainer ref={navRef}><Stack.Navigator screenOptions={{ headerShown: false }}>
    <Stack.Screen name="Menu" component={Menu} />
    {Object.entries(S).map(([n, C]) => <Stack.Screen key={n} name={n} component={C} />)}
    <Stack.Screen name="BuddyHome" component={BuddyHome} /><Stack.Screen name="Next" component={Next} />
  </Stack.Navigator></NavigationContainer></BlockedIdsProvider></SafeAreaProvider>;
}
registerRootComponent(App);
