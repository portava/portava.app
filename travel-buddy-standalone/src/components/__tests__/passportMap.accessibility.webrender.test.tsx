/**
 * The passport map in a browser: react-native-web passes `accessibilityState` and
 * `accessibilityValue` on to nobody, so this asks the document itself what is said.
 */
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MapTab } from '../MapTab.web.tsx';
import { DestinationsTab } from '../passport/DestinationsTab.web.tsx';

// NOTE: intentionally exhaustive — no sign-in and no database in this test.
jest.mock('../../lib/supabase.ts', () => ({ supabase: null, isSupabaseConfigured: false }));
// NOTE: intentionally exhaustive — one country with stamps is all the page reads here.
jest.mock('../../services/passportStamps.ts', () => ({
  getPassportMap: async () => ({ ok: true, data: { countries: ['Japan'], cities: ['Tokyo'], markers: [{ country: 'Japan', city: 'Tokyo', stampCount: 2, verificationLevel: 'gps' }] } }),
}));
// NOTE: intentionally exhaustive — the two people behind the rings.
jest.mock('../../services/map.ts', () => ({ listNearbyUsers: async () => [{ id: 'new', name: 'Ana Costa', avatarUrl: null }, { id: 'seen', name: 'Ben Ito', avatarUrl: null }] }));
// NOTE: intentionally exhaustive — one ring that is new and one that was seen.
jest.mock('../../hooks/useHighlightRingState.ts', () => ({ useHighlightRingState: (id: string) => ({ hasActive: true, allViewed: id === 'seen', highlights: null }) }));
// NOTE: intentional stub — the viewer behind the ring is not under test.
jest.mock('../HighlightViewer.tsx', () => ({ HighlightViewer: () => null }));

async function show(page: React.ReactElement) {
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () => { root.render(page); });
  return root;
}
const button = (name: string) => {
  const found = Array.from(document.querySelectorAll<HTMLElement>('[role="button"], button')).filter((el) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim() === name);
  expect(found.map(() => name)).toEqual([name]);
  return found[0];
};
const press = (name: string) => act(async () => { button(name).click(); });

it('tells new highlights from those already seen, and which country is chosen', async () => {
  const root = await show(<MapTab postcards={[]} currentCity="Tokyo" currentUserId="me" />);
  expect(button('Open highlights for Ana Costa, new')).toBeTruthy();
  expect(button('Open highlights for Ben Ito, all viewed')).toBeTruthy();
  expect(button('Japan, 2 stamps').getAttribute('aria-pressed')).toBe('false');
  await press('Japan, 2 stamps');
  expect(button('Japan, 2 stamps').getAttribute('aria-pressed')).toBe('true');
  await act(async () => { root.unmount(); });
});

it('says which view, filter and destination is chosen', async () => {
  const trip = { id: 't', title: 'Autumn', destinationCity: 'Tokyo', destinationCountry: 'Japan', startDate: '2026-10-02', endDate: '2026-10-20', status: 'completed' } as never;
  const root = await show(<DestinationsTab memories={[]} stamps={[]} postcards={[]} trips={[trip]} />);
  const pressed = (name: string) => button(name).getAttribute('aria-pressed');
  expect([pressed('List'), pressed('Map'), pressed('All'), pressed('Trips 1')]).toEqual(['true', 'false', 'true', 'false']);
  await press('Trips 1');
  await press('Map');
  expect([pressed('List'), pressed('Map'), pressed('All'), pressed('Trips 1')]).toEqual(['false', 'true', 'false', 'true']);
  expect(pressed('Tokyo')).toBe('false');
  await press('Tokyo');
  expect(pressed('Tokyo')).toBe('true');
  await act(async () => { root.unmount(); });
});
