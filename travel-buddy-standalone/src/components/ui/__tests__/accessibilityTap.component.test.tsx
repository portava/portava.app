/**
 * The double tap of a screen reader on a control that has another one lying over its middle.
 *
 * On an iPhone VoiceOver first asks the control itself (`onAccessibilityTap`). Without an answer it touches the middle
 * of the control, and there lies the sheet, the menu or the photograph: "Close menu" chose what stood in the middle.
 * With an answer it touches nothing, so the action runs once. A finger never raises this event, and Android does not
 * know it: there the press and the action "activate" do the work, as before.
 */
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Alert, Text } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('../../../features/map/telemetry/mapTelemetry', () => ({
  ...jest.requireActual('../../../features/map/telemetry/mapTelemetry'), emitMapEvent: jest.fn(),
}));
jest.mock('../../../features/telegraph/settings/threadNotificationApi.ts', () => ({
  ...jest.requireActual('../../../features/telegraph/settings/threadNotificationApi.ts'),
  fetchThreadNotificationPolicy: async () => ({ ok: false, message: 'offline' }),
}));
// NOTE: intentionally exhaustive, the observation is never sent here and the real module imports Supabase.
jest.mock('../../../services/mapObservations.ts', () => ({ submitMapObservation: jest.fn() }));
// NOTE: intentionally exhaustive, no photo is taken here and the real module imports Supabase.
jest.mock('../../../services/media.ts', () => ({ uploadMedia: jest.fn() }));

import { WatchRadialMenu } from '../../media/WatchRadialMenu.tsx';
import { PassportPortrait } from '../../passport/PassportPortrait.tsx';
import { MapLongPressMenu } from '../../map/MapLongPressMenu.tsx';
import { LivePlaceSheet } from '../../map/LivePlaceSheet.tsx';
import { MapContributionSheet } from '../../map/MapContributionSheet.tsx';
import { WhyShownSheet } from '../../map/WhyShownSheet.tsx';
import { ReactionPicker } from '../../ReactionPicker.tsx';
import { OpenPostStop } from '../../cards/OpenPostStop.tsx';
import { ComposerPlusMenu } from '../../../features/telegraph/composer/ComposerPlusMenu.tsx';
import { ThreadNotificationSheet } from '../../../features/telegraph/settings/ThreadNotificationSheet.tsx';
import { DisambiguationSheet } from '../../../platform/input-assistance/components/DisambiguationSheet.tsx';
import { PortavaSheet } from '../PortavaSheet.tsx';
import { DraftDismiss, DraftInput, Modal } from '../Modal.tsx';
import { point, type MapObject } from '../../../types/mapObjects.ts';
import type { PublicProfile } from '../../../types/models.ts';

const done = jest.fn(), other = jest.fn();
beforeEach(() => { jest.useFakeTimers(); done.mockClear(); other.mockClear(); });
afterEach(async () => { await cleanup(); jest.restoreAllMocks(); jest.useRealTimers(); });
const settle = () => act(async () => { jest.advanceTimersByTime(600); });

const place = {
  id: 'place:p1', kind: 'place', geometry: point(16.05, 108.22), title: 'Cong Caphe', privacyClass: 'place_level',
  renderingPriority: 50, interaction: { actions: ['view'], opensSheet: true },
} as MapObject;
const watchMenu = <WatchRadialMenu visible onDismiss={done} onSaveGem={other} onAddToTrip={other} onShareTelegraph={other} onFindHere={other} />;
const portrait = (
  <PassportPortrait profile={{ id: 'p1', displayName: 'Maya Chen', avatarUrl: null } as PublicProfile} width={130} height={164}
    hasActive allViewed={false} ringLabel="Open highlights" onRingPress={done} onPress={other} />
);
const mapMenu = <MapLongPressMenu visible target={{ kind: 'coordinate', lat: 30.28, lng: -97.75 }} anchor={{ x: 160, y: 300 }} onSelect={other} onClose={done} />;

const STOPS: [string, string, React.ReactElement][] = [
  ['the quick menu of Watch', 'Close menu', watchMenu],
  ['the ring around the passport photograph', 'Open highlights', portrait],
  ['the menu of a long press on the map', 'Dismiss menu', mapMenu],
  ['the reactions', 'Close', <ReactionPicker visible myReaction={null} onSelect={other} onRemove={other} onClose={done} />],
  ['"Why am I seeing this" of the map', 'Dismiss explanation', <WhyShownSheet visible object={place} onClose={done} now={0} />],
  ['a report about a place', 'Dismiss', <MapContributionSheet visible object={place} onClose={done} onSubmit={other} now={0} />],
  ['the plus menu of a chat', 'Close menu', <ComposerPlusMenu visible onClose={done} onSelect={other} />],
  ['the notification choices of a chat', 'Close notification settings', <ThreadNotificationSheet visible threadId="t-1" onClose={done} />],
  // It was marked as modal beside its backdrop, which took "Close" away from VoiceOver. The window around both keeps the focus in.
  ['"Which one do you mean"', 'Close', <DisambiguationSheet visible query="Paris" candidates={[]} onSelect={other} onSearchInstead={other} onClose={done} />],
  ['the caption of a post', 'A walk with @ana', <OpenPostStop label="A walk with @ana" onOpen={done} />],
  ['a sheet', 'Close', <PortavaSheet visible onClose={done}><Text>Words</Text></PortavaSheet>],
];

describe.each(STOPS)('%s', (_where, label, shown) => {
  // Where a sheet has a close button too, the stop behind it comes first.
  const stop = () => screen.getAllByLabelText(label)[0]!;

  it('answers the double tap itself, once', async () => {
    await render(shown);
    await settle();
    expect(stop().props.accessible).toBe(true);
    await fireEvent(stop(), 'accessibilityTap');
    await settle();
    expect(done).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  it('runs once for a finger, as before', async () => {
    await render(label === 'A walk with @ana' ? <Text onPress={done}>{shown}</Text> : shown);
    await settle();
    await fireEvent.press(stop());
    await settle();
    expect(done).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });
});

it.each([['the passport photograph', portrait, 'Open highlights'], ['a post', <OpenPostStop label="Open post" onOpen={done} />, 'Open post']])(
  'keeps the action of Android on %s', async (_where, shown, label) => {
    await render(shown);
    const stop = screen.getByLabelText(label);
    expect(stop.props.accessibilityActions).toEqual([{ name: 'activate' }]);
    await fireEvent(stop, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(done).toHaveBeenCalledTimes(1);
  });

it('the place sheet at its largest goes back to the middle size', async () => {
  await render(<LivePlaceSheet object={place} onClose={other} onSnapChange={done} initialSnap="full" />);
  await settle();
  done.mockClear();
  await fireEvent(screen.getByLabelText('Collapse place details'), 'accessibilityTap');
  await settle();
  expect(done.mock.calls).toEqual([['half']]);
});

describe('a backdrop of a sheet with text in it', () => {
  const form = (disabled = false) => (
    <Modal visible onRequestClose={done}>
      <DraftInput testID="draft" defaultValue="" />
      <DraftDismiss testID="outside" onPress={done} disabled={disabled} />
    </Modal>
  );

  it('asks before it drops the text, as it does for a finger', async () => {
    const question = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await render(form());
    await fireEvent.changeText(screen.getByTestId('draft'), 'my words');
    await fireEvent(screen.getByTestId('outside'), 'accessibilityTap');
    expect(question).toHaveBeenCalledTimes(1);
    expect(done).not.toHaveBeenCalled();
    await act(async () => { question.mock.calls[0]![2]![1]!.onPress!(); });
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('closes at once without text, and does nothing while it is switched off', async () => {
    await render(form());
    await fireEvent(screen.getByTestId('outside'), 'accessibilityTap');
    expect(done).toHaveBeenCalledTimes(1);
    await screen.rerender(form(true));
    expect(screen.getByTestId('outside').props.onAccessibilityTap).toBeUndefined();
  });
});

/** Pages and players that are mounted elsewhere: here only that the stop hands both ways to the same function. */
it.each([
  ['app/event/[id].tsx', 'accessibilityLabel="Close RSVP menu"', 'dismissRsvpMenu'],
  ['app/messages/[id].tsx', 'accessibilityLabel="Close message actions"', 'onCancel'],
  ['app/u/[username].tsx', 'accessibilityLabel="Close profile menu"', 'dismissMenu'],
  ['src/components/StoryComposer.tsx', 'accessibilityLabel="Close audience picker"', 'closeVisibility'],
  ['src/components/discovery/DiscoveryMapView.tsx', 'accessibilityLabel="Close" style={StyleSheet.absoluteFill}', '() => setLegendOpen(false)'],
  ['src/features/memories/actions/MemoryActionBar.tsx', 'style={album.shade} onPress={() => setPlan(null)}', '() => setPlan(null)'],
  ['src/features/memories/actions/MemoryActionBar.tsx', 'style={album.shade} onPress={() => setForward(null)}', '() => setForward(null)'],
  ['src/features/passport/PassportQrSheet.tsx', 'accessibilityLabel="Dismiss"', 'close'],
])('%s', (file, label, action) => {
  const source = readFileSync(join(__dirname, '../../../..', file), 'utf8');
  const at = source.indexOf(label);
  expect(at).toBeGreaterThan(0);
  const stop = source.slice(source.lastIndexOf('<Pressable', at), source.indexOf('/>', at));
  expect(stop).toContain(`onPress={${action}}`);
  expect(stop).toContain(`onAccessibilityTap={${action}}`);
});
