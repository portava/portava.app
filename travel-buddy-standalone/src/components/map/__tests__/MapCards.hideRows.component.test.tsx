/** "Hide this category" and "Mute #topic" on what opens for a pin: the sheet, the card with its action row, the Live Pulse card. */
import React from 'react';
import { Dimensions } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { LivePlaceSheet } from '../LivePlaceSheet.tsx';
import { MapEntityActionRow } from '../MapEntityActionRow.tsx';
import { LivePulseCard } from '../LivePulseCard.tsx';
import { mapObjectsToEntities, type MapEntity } from '../../../types/mapTypes.ts';
import { eventObject, gemObject, placeObject } from '../../../__fixtures__/mapEntities.ts';
import { _resetHiddenChoices } from '../../../services/hiddenChoices.ts';
import { patchCompassPreferences } from '../../../services/compass.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

jest.mock('../../../services/compass.ts', () => ({ ...jest.requireActual('../../../services/compass.ts'), patchCompassPreferences: jest.fn() }));
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 's', isCurrent: () => true }),
}));

// The sheet's scrim cannot be drawn at a real height in a test; see LivePlaceSheet.contributionGate.component.test.tsx.
beforeAll(() => { jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 0, scale: 2, fontScale: 1 }); });
afterAll(() => { jest.restoreAllMocks(); });

const save = patchCompassPreferences as jest.Mock;
beforeEach(() => { setDiscoveryViewerFromSession('me'); _resetHiddenChoices(); save.mockReset().mockResolvedValue({ ok: true }); });
const hideBy = async (menu: RegExp, row: string) => {
  await fireEvent.press(screen.getByRole('button', { name: menu }));
  await fireEvent.press(screen.getByText(row));
  return save.mock.calls.at(-1)![0].list_changes;
};

it.each([
  ['gem', gemObject({ category: 'viewpoint', vibeTags: ['quiet'] }), 'Mute #quiet', { muted_hashtags: { add: ['quiet'] } }],
  ['event', eventObject({ category: 'Food' }), 'Hide this category (food)', { hidden_categories: { add: ['food'] } }],
  ['place', placeObject(), 'Hide this category (night market)', { hidden_categories: { add: ['night_market'] } }],
])('the sheet and the card of a %s', async (_name, pin, row, sent) => {
  const sheet = await render(<LivePlaceSheet object={pin} onClose={jest.fn()} />);
  expect(await hideBy(/^Hide or mute from/, row)).toEqual(sent);
  await sheet.unmount();
  await render(<MapEntityActionRow entity={mapObjectsToEntities([pin])[0]!} />);
  expect(await hideBy(/^Hide or mute from/, row)).toEqual(sent);
});

it('a place from Discovery has it too; their own save, a stop of their trip and a pin without a category have not', async () => {
  const listed = { id: 'place:1', type: 'places', lat: 1, lng: 1, payload: { id: '1', name: 'Neon', category: 'nightlife', tags: ['osm:node/1'] }, actionCapabilities: ['share'] } as unknown as MapEntity;
  const row = await render(<MapEntityActionRow entity={listed} />);
  await fireEvent.press(screen.getByRole('button', { name: /^Hide or mute from/ }));
  expect(screen.getByText('Hide this category (nightlife)')).toBeTruthy();
  expect(screen.queryByText(/^Mute/)).toBeNull();
  await row.unmount();
  for (const pin of [placeObject({ kind: 'saved_place' }), placeObject({ payload: { category: 'food', role: 'stop' } }), placeObject({ payload: { category: null } })]) {
    const sheet = await render(<LivePlaceSheet object={pin} onClose={jest.fn()} />);
    expect(screen.queryByRole('button', { name: /^Hide or mute from/ })).toBeNull();
    await sheet.unmount();
  }
});

it('the Live Pulse card of a gem', async () => {
  const gem = { id: 'hidden_gem:g', item_type: 'hidden_gem', item_id: 'g', status_label: 'My Plan', title: 'Stairs', subtitle: null, city: 'Rome', starts_at: null, ends_at: null, people_count: null, user_relationship: 'available', primary_action: null, secondary_action: null, reason_labels: [], expires_at: null, is_joinable: false, feedback: { category: 'viewpoint', hashtags: [] } } as const;
  const open = jest.fn(), dismiss = jest.fn();
  await render(<LivePulseCard items={[gem as any]} onDeepLink={open} onDismiss={dismiss} />);
  const map = screen.getByRole('button', { name: /Stairs.*Show on map/ });
  // VoiceOver groups descendants of a button. A nested menu cannot be focused.
  for (const name of [/^Hide or mute from Stairs/, /^Dismiss this update$/]) {
    let parent = screen.getByRole('button', { name }).parent;
    while (parent) {
      expect(parent).not.toBe(map);
      parent = parent.parent;
    }
  }
  await fireEvent(map, 'accessibilityAction', { nativeEvent: { actionName: 'other' } });
  expect(dismiss).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Dismiss this update' }));
  expect(dismiss).toHaveBeenCalledWith(gem);
  expect(open).not.toHaveBeenCalled();
  await fireEvent.press(map);
  expect(open).toHaveBeenCalledTimes(1);
  expect(await hideBy(/^Hide or mute from Stairs/, 'Hide this category (viewpoint)')).toEqual({ hidden_categories: { add: ['viewpoint'] } });
});
