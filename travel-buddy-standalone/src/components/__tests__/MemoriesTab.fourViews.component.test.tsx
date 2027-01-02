/** The existing Trips/Places/Timeline/Map grouping proofs remain in this file.
 * All five named tabs are now present. MemoryPeopleView.component.test.tsx and
 * passportMemorySources.db.test.ts prove the separate, live source/consent path.
 */
import React from 'react';
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react-native';

jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return new Proxy(actual, {
    get(target, prop, receiver) {
      if (prop === 'Modal') {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const R = require('react') as typeof import('react');
        return ({ children, visible }: { children?: React.ReactNode; visible?: boolean }) =>
          visible ? R.createElement(target.View as React.ComponentType, null, children) : null;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
});
// NOTE: intentionally exhaustive — expo-image-picker pulls native camera/permission modules unavailable in jest-expo; the picker is not exercised here.
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
  launchImageLibraryAsync: jest.fn().mockResolvedValue({ canceled: true, assets: [] }),
  MediaTypeOptions: { Images: 'Images' },
}));
// NOTE: intentionally exhaustive — media.ts calls the API server + Supabase; not exercised by the view switcher under test.
jest.mock('../../services/media', () => ({ uploadMedia: jest.fn() }));
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../services/__tests__/observedOwnerSessionFixture.ts';
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../services/apiToken.ts'),freshToken:async()=>mockToken,
}));

let mockToken='';
const savedFetch=global.fetch;
const savedOrigin=process.env.EXPO_PUBLIC_API_BASE_URL;
function signIn(user:string){
  mockToken=observedOwnerAccessToken(user,'s-'+user);
  setDiscoveryViewerFromSession(user);
  seedObservedOwnerSession(user,'s-'+user);
}
beforeEach(()=>{
  process.env.EXPO_PUBLIC_API_BASE_URL='https://api.test';
  signIn('owner');
});
afterEach(async()=>{
  await cleanup();
  jest.restoreAllMocks();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch=savedFetch;
  if(savedOrigin===undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL=savedOrigin;
});
function checkButton(name:string) {
  const button=screen.getByRole('button',{name});
  for(let parent=button.parent;parent;parent=parent.parent) expect(parent.props.accessible).not.toBe(true);
  return button;
}
const result=(status:number,data:unknown)=>({status,ok:status>=200&&status<300,json:async()=>data});

// Keep bookmark hydration out of the visibility transport assertions.
jest.mock('../../services/collections.ts', () => ({
  ...jest.requireActual('../../services/collections.ts'), checkSaved:jest.fn(async()=>false),
}));
jest.mock('../CachedImage.tsx', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { CachedImage: (p: Record<string, unknown>) => R.createElement(View as React.ComponentType, p) };
});
jest.mock('../ui/KeyboardSafeView', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return { KeyboardSafeView: ({ children }: { children: unknown }) => R.createElement(View, null, children) };
});
// NOTE: intentionally exhaustive — SharedVideoPlayer wraps expo-av (native AV); rendered inert here.
jest.mock('../ui/SharedVideoPlayer', () => ({ SharedVideoPlayer: () => null }));
// NOTE: intentionally exhaustive — VideoThumbnail decodes video frames via native modules; rendered inert here.
jest.mock('../ui/VideoThumbnail', () => ({ VideoThumbnail: () => null }));
// NOTE: intentionally exhaustive — MediaSourceSheet opens native camera/library pickers; rendered inert here.
jest.mock('../ui/MediaSourceSheet', () => ({ MediaSourceSheet: () => null }));
// NOTE: intentionally exhaustive — GlobalPlacePicker starts location work + safe-area reads on mount; rendered inert here.
jest.mock('../selectors/GlobalPlacePicker', () => ({ GlobalPlacePicker: () => null }));
// NOTE: intentionally exhaustive — overrides the GLOBAL maplibre stub from
// jest.config.js, which renders `Marker` as a childless <View /> and therefore
// swallows every pin. jest.config.js documents this per-file override as the
// supported way to "assert on map behaviour". Only Map/Camera/Marker are used
// by MemoriesMapView; Marker here renders its children so the pins are real
// nodes in the tree rather than an assumption.
jest.mock('@maplibre/maplibre-react-native', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    Map: ({ children }: { children?: unknown }) =>
      R.createElement(View, { testID: 'maplibre-map' }, children),
    Camera: () => R.createElement(View, null),
    Marker: ({ children }: { children?: unknown }) => R.createElement(View, null, children),
  };
});

import { MemoriesTab } from '../MemoriesTab.tsx';
import type { PassportMemory } from '../../services/passportStamps.ts';
import type { TripRow } from '../../services/trips.ts'; jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }) }));

function mem(over: Partial<PassportMemory>): PassportMemory {
  return {
    id: 'm', status: 'active', title: 'Untitled', description: null, country: null, city: null,
    neighborhood: null, category: null, visibility: 'public', verificationLevel: 'none',
    sourceType: null, photoUrl: null, mediaType: null, planId: null, tripId: null,
    suggestionReason: null, earnedAt: '2026-09-01T00:00:00Z', createdAt: '2026-09-01T00:00:00Z',
    ...over,
  } as PassportMemory;
}

function trip(over: Partial<TripRow>): TripRow {
  return {
    id: 't', ownerId: 'u', title: 'A Trip', destinationCity: 'Bangkok', destinationCountry: 'Thailand',
    neighborhoods: [], startDate: null, endDate: null, status: 'planning', visibility: 'private',
    travelStyle: null, openToMeet: false, coverUrl: null, coverMediaType: null, progress: 0,
    tripType: null, timezone: null, destinationLat: null, destinationLng: null,
    destinationPlaceId: null,
    ...over,
  } as TripRow;
}

const memories = [
  mem({ id: 'm-bkk', title: 'Sky Bar', city: 'Bangkok', country: 'Thailand', tripId: 't1', earnedAt: '2026-09-20T00:00:00Z' }),
  mem({ id: 'm-han', title: 'Beach Day', city: 'Hanoi', country: 'Vietnam', tripId: 't2', earnedAt: '2026-08-05T00:00:00Z' }),
];
const trips = [
  trip({ id: 't1', title: 'Songkran', destinationCity: 'Bangkok', destinationCountry: 'Thailand' }),
  trip({ id: 't2', title: 'Hanoi Week', destinationCity: 'Hanoi', destinationCountry: 'Vietnam' }),
];

function renderTab() {
  return render(<MemoriesTab memories={memories} onReload={jest.fn()} trips={trips} />);
}

it('offers the grid plus all five §15 views', async () => {
  await renderTab();

  for (const mode of ['all', 'trips', 'places', 'people', 'timeline', 'map']) {
    expect(screen.getByTestId(`memories-view-${mode}`)).toBeTruthy();
  }
  // People has its own live association/consent tests; these four continue to
  // prove their existing grouping behavior, not a proxy for participant proof.
});

it('Trips groups memories under their trip titles', async () => {
  await renderTab();
  fireEvent.press(screen.getByTestId('memories-view-trips'));

  expect(await screen.findByTestId('memories-view-trips-list')).toBeTruthy();
  expect(screen.getByTestId('memories-trips-header-t1')).toBeTruthy();
  expect(screen.getByTestId('memories-trips-header-t2')).toBeTruthy();
  expect(screen.getByText('Songkran')).toBeTruthy();
  expect(screen.getByText('Hanoi Week')).toBeTruthy();
  expect(screen.getByText('Sky Bar')).toBeTruthy();
  expect(screen.getByText('Beach Day')).toBeTruthy();
});

it('Places groups memories by city', async () => {
  await renderTab();
  fireEvent.press(screen.getByTestId('memories-view-places'));

  expect(await screen.findByTestId('memories-view-places-list')).toBeTruthy();
  expect(screen.getByTestId('memories-places-header-bangkok|thailand')).toBeTruthy();
  expect(screen.getByTestId('memories-places-header-hanoi|vietnam')).toBeTruthy();
  expect(screen.getByText('Bangkok')).toBeTruthy();
  expect(screen.getByText('Hanoi')).toBeTruthy();
});

it('Timeline still groups by month (unchanged by the new views)', async () => {
  await renderTab();
  fireEvent.press(screen.getByTestId('memories-view-timeline'));

  expect(await screen.findByTestId('memories-view-timeline-list')).toBeTruthy();
  expect(screen.getByText('September 2026')).toBeTruthy();
  expect(screen.getByText('August 2026')).toBeTruthy();
});

it('Map renders a real map with one pin per city', async () => {
  await renderTab();
  fireEvent.press(screen.getByTestId('memories-view-map'));

  expect(await screen.findByTestId('memories-view-map-list')).toBeTruthy();
  expect(screen.getByTestId('memories-map-view')).toBeTruthy();
  // The maplibre jest stub renders testID="maplibre-map" — so this asserts the
  // MAP ITSELF is mounted, not merely that a container div exists.
  expect(screen.getByTestId('maplibre-map')).toBeTruthy();
  expect(screen.getByTestId('memories-map-pin-bangkok|thailand')).toBeTruthy();
  expect(screen.getByTestId('memories-map-pin-hanoi|vietnam')).toBeTruthy();
});

it('Map states how many memories it cannot place instead of dropping them', async () => {
  await render(
    <MemoriesTab
      memories={[
        mem({ id: 'ok', title: 'Sky Bar', city: 'Bangkok', country: 'Thailand' }),
        mem({ id: 'nowhere', title: 'Somewhere', city: null }),
      ]}
      onReload={jest.fn()}
      trips={[]}
    />,
  );
  fireEvent.press(screen.getByTestId('memories-view-map'));

  const note = await screen.findByTestId('memories-map-unplotted');
  expect(note).toBeTruthy();
  expect(screen.getByText(/1 memory is not on the map/)).toBeTruthy();
});

it('adds fullscreen photo viewing while preserving the Memory photo edit action', async () => {
  await render(<MemoriesTab memories={[mem({ title: 'Photo memory', photoUrl: 'https://example.com/original.jpg', mediaType: 'image' })]} onReload={jest.fn()} />);
  await fireEvent.press(checkButton('View photo full screen'));
  expect(screen.getByTestId('fullscreen-photo-canvas')).toBeTruthy(); expect(screen.queryByText('Edit Memory')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Close full-screen photo'));
  expect(screen.queryByTestId('fullscreen-photo-canvas')).toBeNull();
  await fireEvent.press(checkButton('Edit Memory photo')); expect(screen.getByText('Edit Memory')).toBeTruthy();
});

describe('Memory audience',()=>{
  let save:jest.Mock;
  const reload=jest.fn();
  beforeEach(()=>{
    save=jest.fn();
    global.fetch=save;
    reload.mockClear();
  });
  async function open(){
    await render(<MemoriesTab memories={[mem({title:'Sky Bar'})]} onReload={reload} />);
    await fireEvent.press(screen.getByText('Public'));
    await screen.findByText('Memory visibility');
  }
  test('closing leaves the audience alone, and every option is separate',async()=>{
    await open();
    for(const label of ['Public','Circle','Crew','Private']) {
      const choice=screen.getByRole('radio',{name:label,checked:label==='Public'});
      for(let p=choice.parent;p;p=p.parent) expect(p.props.accessible).not.toBe(true);
    }
    await fireEvent.press(checkButton('Cancel visibility change'));
    expect(save).not.toHaveBeenCalled();
    expect(checkButton('Memory visibility, Sky Bar, Public')).toBeTruthy();
  });

  test.each(['refusal','lost','wrong memory','wrong status'])('keeps the last confirmed audience on %s, then allows a retry',async reason=>{
    if(reason==='lost') save.mockRejectedValueOnce(new Error('connection lost'));
    else save.mockResolvedValueOnce(result(reason==='refusal'?403:200,{id:reason==='wrong memory'?'other':'m',updated:reason!=='wrong status'}));
    await open();
    await fireEvent.press(screen.getByText('Private'));
    await screen.findByText(/Could not confirm visibility/);
    expect(screen.getByRole('radio',{name:'Public',checked:true})).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(1);
    save.mockResolvedValueOnce(result(200,{id:'m',updated:true}));
    await fireEvent.press(screen.getByRole('radio',{name:'Private'}));
    await waitFor(()=>expect(screen.queryByText('Memory visibility')).toBeNull());
    expect(checkButton('Memory visibility, Sky Bar, Private')).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0]).toBe('https://api.test/api/me/passport/memories/m');
    expect(save.mock.calls[1][1].method).toBe('PATCH');
    expect(JSON.parse(save.mock.calls[1][1].body)).toEqual({visibility:'private'});
    expect(reload).toHaveBeenCalled();
  });
  test('while a write is pending repeated taps cannot submit twice and a new account cannot receive the result',async()=>{
    let release!:(v:unknown)=>void;
    save.mockImplementation(()=>new Promise(done=>{release=done;}));
    await open();
    const target=screen.getByText('Private');
    await act(async()=>{void fireEvent.press(target);void fireEvent.press(target);});
    await waitFor(()=>expect(save).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('radio',{name:'Private',checked:false,busy:true,disabled:true})).toBeTruthy();
    expect(screen.getByRole('radio',{name:'Public',checked:true,disabled:true})).toBeTruthy();
    await act(async()=>{signIn('other');release(result(200,{id:'m',updated:true}));});
    expect(screen.queryByText('Memory visibility')).toBeNull();
    expect(screen.queryByLabelText('Memory visibility, Sky Bar, Private')).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });
});

it('the named close and edit controls work without writing a change',async()=>{
  const spy=jest.fn();global.fetch=spy;
  await render(<MemoriesTab memories={[mem({title:'My photo',mediaType:'image',photoUrl:'https://example.test/photo'})]} onReload={jest.fn()}/>);
  await fireEvent.press(checkButton('Edit memory, My photo'));
  await fireEvent.press(checkButton('Remove memory photo'));
  await fireEvent.press(checkButton('Close memory editor'));
  await fireEvent.press(screen.getByText('Add'));
  await fireEvent.press(checkButton('Close new memory'));
  // The new form reads the person's default visibility once. Nothing else is asked, and nothing is written.
  expect(spy.mock.calls.map(([url,init])=>[init.method??'GET',new URL(url).pathname])).toEqual([['GET','/api/me/passport/visibility-preferences']]);
});

it.each([false,true])('the video action returns to the memory list (collapsed=%s)',async collapsed=>{
  await render(<MemoriesTab collapsed={collapsed} memories={[mem({title:'My video',mediaType:'video',photoUrl:'https://example.test/clip'})]} onReload={jest.fn()}/>);
  if(collapsed) await fireEvent.press(screen.getByText('Memories (1)'));
  await fireEvent.press(checkButton('Play memory video, My video'));
  await fireEvent.press(checkButton('Close memory video'));
  expect(screen.queryByLabelText('Close memory video')).toBeNull();
});

it('"+2 more memories" shows the other two, and opens no form for a new one',async()=>{
  const titles=[1,2,3,4,5,6,7].map(n=>`Memory ${n}`);
  const onScreen=()=>screen.getAllByText(/^Memory \d$/).map(node=>node.props.children);
  await render(<MemoriesTab collapsed memories={titles.map(title=>mem({id:title,title}))} onReload={jest.fn()}/>);
  await fireEvent.press(screen.getByText('Memories (7)'));
  expect(onScreen()).toEqual(titles.slice(0,5));
  await fireEvent.press(checkButton('+2 more memories'));
  expect(onScreen()).toEqual(titles);
  expect(screen.queryByText(/more memories/)).toBeNull();
  expect(screen.queryByText('New Memory')).toBeNull();
  // The form is still behind its own button, and this is how it would have shown.
  await fireEvent.press(screen.getByText('Add memory'));
  expect(screen.getByText('New Memory')).toBeTruthy();
});
