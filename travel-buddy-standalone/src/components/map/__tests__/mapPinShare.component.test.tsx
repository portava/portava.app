/**
 * Share on the map: the link has to open for whoever gets it.
 *
 * A pin carries the app's own route, and the server does not have a page for every one of them. So every kind
 * of pin that offers Share is shared here, and its address is compared with the server's own table of pages.
 * The map screen's half of the same cases is in app/map/__tests__/mapActionDispatch.component.test.tsx.
 */
import React from 'react';
import { Dimensions, Platform, Share } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// NOTE: only the network behind the row's other buttons is replaced; Share itself is real.
jest.mock('../../../hooks/useFollow.ts', () => ({ useFollow: () => ({ isFollowing: false, loading: false, toggling: false, toggle: jest.fn() }) }));
jest.mock('../../../hooks/useBlockUser.ts', () => ({ useBlockUser: () => ({ doBlock: jest.fn(), loading: false }) }));
jest.mock('../../PlanPickerController.tsx', () => ({ usePlanPicker: () => ({ open: jest.fn(), isAdded: () => false }) }));
jest.mock('../../discovery/TripWishlistPicker.tsx', () => ({ TripWishlistPicker: () => null }));
// NOTE: a stand-in on purpose, the form for a report is not opened here.
jest.mock('../../ReportSheet.tsx', () => ({ ReportSheet: () => null }));

import { MapEntityActionRow } from '../MapEntityActionRow.tsx';
import { LivePlaceSheet } from '../LivePlaceSheet.tsx';
import { mapObjectToEntity, type MapEntity } from '../../../types/mapTypes.ts';
import type { MapObject } from '../../../types/mapObjects.ts';
import { checkpointToMapObject } from '../../../features/map/presence/locateFriends.ts';
import { meetingPointObject, savedPlaceObject, tripObject } from '../../../__fixtures__/mapEntities.ts';
import { PIN_ID, SHAREABLE_PINS, compassPick, kindsOfferingShare, serverAvailable, serverPages } from '../../../__fixtures__/shareablePins.ts';

let share: jest.SpyInstance;
beforeEach(() => {
  // The real sheet needs a window of no height here: see LivePlaceSheet.contributionGate.component.test.tsx.
  jest.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 0, scale: 2, fontScale: 1 });
  share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
});
afterEach(() => { jest.restoreAllMocks(); });

/** What the row sends, as the text and the address in it. */
async function shareFromCard(entity: MapEntity): Promise<{ text: string; address: string }> {
  await render(<MapEntityActionRow entity={entity} />);
  fireEvent.press(screen.getByTestId('map-action-share'));
  await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
  const { message, url } = share.mock.calls[0][0] as { message: string; url?: string };
  const lines = message.split('\n');
  const address = url ?? lines.pop()!;
  return { text: lines.join('\n'), address };
}

async function cardOffersShare(entity: MapEntity) {
  await render(<MapEntityActionRow entity={entity} />);
  return screen.queryByTestId('map-action-share') !== null;
}

async function sheetOffersShare(pin: MapObject) {
  await render(<LivePlaceSheet object={pin} onClose={() => {}} onAction={() => {}} />);
  expect(screen.getByLabelText('Close')).toBeTruthy();
  return screen.queryByLabelText('Share') !== null;
}

(serverAvailable ? describe : describe.skip)('the address that is shared', () => {
  it.each(SHAREABLE_PINS)('%s goes to a page the server has', async (_name, pin, id) => {
    const { text, address } = await shareFromCard(mapObjectToEntity(pin)!);
    const { pathname, search } = new URL(address);
    const [, page, ...rest] = pathname.split('/');
    expect(serverPages()).toContain(page);
    expect([rest, search]).toEqual([[id], '']);
    expect(text.split('\n')[0]).toBe(`Check out ${pin.title} on Portava!`);
  });

  it('is looked at for every kind that offers Share', () => {
    expect(serverPages().length).toBeGreaterThan(5);
    expect(kindsOfferingShare()).toEqual([...new Set(SHAREABLE_PINS.map(([, pin]) => pin.kind))].sort());
  });
});

it('leaves out what only this app reads from the route', async () => {
  const pin = tripObject({ id: PIN_ID, visibility: 'public' });
  pin.interaction!.detailRoute += '?focus=plan';
  expect((await shareFromCard(mapObjectToEntity(pin)!)).address).toMatch(new RegExp(`/trips/${PIN_ID}$`));
});

it('is sent once on Android, inside the text', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  await shareFromCard(mapObjectToEntity(meetingPointObject())!);
  expect(share.mock.calls[0][0]).toEqual({ message: expect.stringMatching(/^Check out Dragon Bridge, east side on Portava!\nOnly people on this trip can open it\.\nhttps:\/\/[^\s]+\/trips\/[\w-]+$/) });
});

describe('who can open it', () => {
  it('is said for a meeting point, which does not say whether its trip is public', async () => {
    const { text } = await shareFromCard(mapObjectToEntity(meetingPointObject())!);
    expect(text).toBe('Check out Dragon Bridge, east side on Portava!\nOnly people on this trip can open it.');
  });

  it('is everybody for a public trip, so nothing is added', async () => {
    const { text } = await shareFromCard(mapObjectToEntity(tripObject({ id: PIN_ID, visibility: 'public' }))!);
    expect(text).toBe('Check out Songkran on Portava!');
  });
});

/** A place of the public map data as the map screen draws it: its page exists only inside this app. */
const mapOnlyPlace = (over: object = {}): MapEntity => {
  const place = { id: 'node/42', name: 'Corner kiosk', category: 'food', ...over } as { id: string; canonicalPlaceId?: string };
  return {
    id: `place:${place.id}`, type: 'places', lat: 16.06, lng: 108.22, payload: place, actionCapabilities: ['save', 'share'],
    detailRoute: `/place/${encodeURIComponent(place.canonicalPlaceId ?? place.id)}?placeJson=${encodeURIComponent(JSON.stringify(place))}`,
  };
};

describe('Share is not offered where the link would show nothing', () => {
  const none: [string, MapObject][] = [
    ['a trip for buddies only', tripObject({ id: PIN_ID, visibility: 'buddies' })],
    ['a trip by invitation', tripObject({ id: PIN_ID, visibility: 'invite' })],
    ['a saved place that is in no catalogue', savedPlaceObject({ payload: { placeId: 'db/x', canonicalPlaceId: null } })],
    ['a place Compass picked, which only this app can look up', compassPick('place')],
    ['a buddy Compass picked, who is known by id and not by handle', compassPick('buddy')],
    ['a checkpoint of a live session, which has no page', checkpointToMapObject({ id: 'c1', label: 'North gate', position: { lat: 16.06, lng: 108.22 }, createdAt: 0 })!],
  ];

  it.each(none)('%s', async (_name, pin) => {
    expect(pin.interaction?.actions).toContain('share');
    expect(await cardOffersShare(mapObjectToEntity(pin)!)).toBe(false);
    expect(await sheetOffersShare(pin)).toBe(false);
  });

  it('a place that only the map data has', async () => {
    expect(await cardOffersShare(mapOnlyPlace())).toBe(false);
  });

  it('but it is offered where there is a page', async () => {
    expect(await sheetOffersShare(meetingPointObject())).toBe(true);
    const { address } = await shareFromCard(mapOnlyPlace({ id: `db/${PIN_ID}`, canonicalPlaceId: PIN_ID }));
    expect(address).toMatch(new RegExp(`/place/${PIN_ID}$`));
  });
});
