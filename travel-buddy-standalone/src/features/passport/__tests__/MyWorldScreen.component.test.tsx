/**
 * Component tests for MyWorldScreen — the standalone My World Passport surface.
 *
 * Covers the four contract points for this screen:
 *   1. Renders the WORLD → Country → City hierarchy from the passport map payload.
 *   2. Privacy (§23 / TABLE 25): coarse place is shown, exact coordinates never.
 *   3. Empty state when the traveller has no place-rooted stamps yet.
 *   4. Deep-link action present — "View on Map" hands off to the main Map, and
 *      a country row deep-links into the existing country stamps screen.
 *   5. (bonus) Error + retry state machine.
 *
 * NOTE: render() is awaited (RNTL 14 + React 19 + jest-expo) or the screen
 * stays unbound and queries throw "render not called".
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import MyWorldScreen from '../MyWorldScreen.tsx';
import { getPassportMap } from '../../../services/passportStamps.ts';
import { router } from 'expo-router';

// NOTE: intentional stub — the real service reaches Supabase auth + the API
// server, neither of which is available in the jest-expo env. getPassportMap is
// the seam under test; _setTestAuthToken is a no-op so imports don't crash.
jest.mock('../../../services/passportStamps', () => ({
  getPassportMap: jest.fn(),
  _setTestAuthToken: jest.fn(),
}));

// NOTE: expo-router requires Expo native navigation modules unavailable in the
// jest-expo env — exhaustive stub of the two members this screen touches.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn() },
}));

// NOTE: react-native-safe-area-context needs a provider that isn't mounted in
// these unit renders — return fixed insets so the screen lays out.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

const mockGetPassportMap = getPassportMap as jest.Mock;
const mockPush = router.push as jest.Mock;

// ── Fixtures ─────────────────────────────────────────────────────────────────
// Japan (Tokyo 4, Kyoto 2) + Thailand (Bangkok 1) → 2 countries, 3 cities, 7 stamps.

function makePayload() {
  return {
    countries: ['Japan', 'Thailand'],
    cities: ['Bangkok', 'Kyoto', 'Tokyo'],
    markers: [
      {
        country: 'Japan',
        city: 'Tokyo',
        neighborhood: 'Shibuya',
        stampCount: 4,
        verificationLevel: 'gps',
        displayLabel: 'Tokyo, Japan',
        // §26 levels 4-6 (census-passport P126). The server has already grouped
        // and already filtered these; the screen renders what it is handed.
        trips: [
          {
            tripId: 'trip-jp',
            title: 'Cherry Blossom Run',
            startDate: '2025-04-01',
            endDate: '2025-04-12',
            stampCount: 3,
            places: [
              { key: 'pl-1', name: 'Meiji Shrine', placeId: 'pl-1', neighborhood: 'Shibuya', stampCount: 2, memoryCount: 1 },
              { key: 'n:Shinjuku', name: 'Shinjuku', placeId: null, neighborhood: 'Shinjuku', stampCount: 1, memoryCount: 0 },
            ],
            memories: [
              { id: 'm1', title: 'Blossoms at dawn', category: 'nature', placeKey: 'pl-1', earnedAt: '2025-04-03T00:00:00Z' },
            ],
          },
          {
            tripId: null,
            title: null,
            startDate: null,
            endDate: null,
            stampCount: 1,
            places: [],
            memories: [],
          },
        ],
      },
      {
        country: 'Japan',
        city: 'Kyoto',
        neighborhood: null,
        stampCount: 2,
        verificationLevel: 'unverified',
        displayLabel: 'Kyoto, Japan',
      },
      {
        country: 'Thailand',
        city: 'Bangkok',
        neighborhood: null,
        stampCount: 1,
        verificationLevel: 'checkin',
        displayLabel: 'Bangkok, Thailand',
      },
    ],
  };
}

beforeEach(() => {
  mockGetPassportMap.mockReset();
  mockPush.mockReset();
});

/** Every word on the page and every word it speaks. The drawings of the cover are full of decimals of their own, so a number is looked for in these. */
function words(node: unknown): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(words).join('\n');
  if (!node || typeof node !== 'object') return '';
  const { props = {}, children } = node as { props?: Record<string, unknown>; children?: unknown };
  const value = props.accessibilityValue as { text?: string } | undefined;
  return [props.accessibilityLabel, props.accessibilityHint, value?.text, props.placeholder, words(children)].filter(Boolean).join('\n');
}

describe('MyWorldScreen', () => {
  it('renders the WORLD → Country → City hierarchy from the passport map payload', async () => {
    mockGetPassportMap.mockResolvedValue({ ok: true, data: makePayload() });

    await render(<MyWorldScreen />);

    // Countries
    await waitFor(() => expect(screen.getByText('Japan')).toBeTruthy());
    expect(screen.getByText('Thailand')).toBeTruthy();

    // Cities under their countries
    expect(screen.getByText('Tokyo')).toBeTruthy();
    expect(screen.getByText('Kyoto')).toBeTruthy();
    expect(screen.getByText('Bangkok')).toBeTruthy();

    // World stats (labels + the unique total-stamps value)
    expect(screen.getByText('Countries')).toBeTruthy();
    expect(screen.getByText('Cities')).toBeTruthy();
    expect(screen.getByText('Stamps')).toBeTruthy();
    expect(screen.getAllByText('7').length).toBeGreaterThan(0); // total stamps
  });

  it('renders §26 levels 4-6 — Trip → Places → Memories — under the city (P126)', async () => {
    mockGetPassportMap.mockResolvedValue({ ok: true, data: makePayload() });

    await render(<MyWorldScreen />);

    // 4 Trip
    await waitFor(() => expect(screen.getByText('Cherry Blossom Run')).toBeTruthy());
    expect(screen.getByTestId('my-world-trip-trip-jp')).toBeTruthy();
    // 5 Places — both the named place and the neighbourhood-only one.
    expect(screen.getByText('Meiji Shrine')).toBeTruthy();
    expect(screen.getByText('Shinjuku')).toBeTruthy();
    // 6 Memories
    expect(screen.getByText('Blossoms at dawn')).toBeTruthy();
    // The untripped bucket is rendered, not hidden — its stamp is not lost.
    expect(screen.getByText('Not on a trip')).toBeTruthy();
    expect(screen.getByTestId('my-world-trip-untripped')).toBeTruthy();
    // A distinct Trip count reaches the world stats and the country line.
    expect(screen.getByText('Trip')).toBeTruthy();
  });

  it('stops cleanly at City when the server sends no deeper levels (P126)', async () => {
    // An older server omits `trips` entirely. Nothing below City renders, and
    // nothing above it changes.
    const payload = makePayload();
    for (const m of payload.markers) delete (m as Record<string, unknown>).trips;
    mockGetPassportMap.mockResolvedValue({ ok: true, data: payload });

    await render(<MyWorldScreen />);

    await waitFor(() => expect(screen.getByText('Tokyo')).toBeTruthy());
    expect(screen.queryByText('Cherry Blossom Run')).toBeNull();
    expect(screen.queryByTestId('my-world-trip-untripped')).toBeNull();
    expect(screen.getByText('Japan')).toBeTruthy();
  });

  it('shows coarse place but never renders exact coordinates (§23)', async () => {
    // Smuggle coordinates onto a marker: even if the payload carried them, the
    // UI must not surface them.
    const payload = makePayload();
    (payload.markers[0] as Record<string, unknown>).lat = 35.658034;
    (payload.markers[0] as Record<string, unknown>).lng = 139.701636;
    mockGetPassportMap.mockResolvedValue({ ok: true, data: payload });

    await render(<MyWorldScreen />);

    // Coarse neighbourhood label IS shown — that is the permitted granularity.
    await waitFor(() => expect(screen.getByText('Shibuya')).toBeTruthy());

    // No decimal-coordinate-looking string anywhere in the rendered tree.
    const treeText = JSON.stringify(screen.toJSON());
    expect(words(screen.toJSON())).not.toMatch(/\d+\.\d{4,}/);
    expect(treeText).not.toContain('35.658034');
    expect(treeText).not.toContain('139.701636');
  });

  it('shows the empty state when the traveller has no place-rooted stamps', async () => {
    mockGetPassportMap.mockResolvedValue({
      ok: true,
      data: { countries: [], cities: [], markers: [] },
    });

    await render(<MyWorldScreen />);

    await waitFor(() =>
      expect(screen.getByText('Your world map is empty')).toBeTruthy(),
    );
    // No country cards rendered.
    expect(screen.queryByText('Japan')).toBeNull();
    expect(screen.getByRole('button', { name: 'Explore the Map' })).toBeTruthy(); // spoken as it is written
  });

  it('deep-links to the main Map (never embeds it) via the "View on Map" action', async () => {
    mockGetPassportMap.mockResolvedValue({ ok: true, data: makePayload() });

    await render(<MyWorldScreen />);

    const mapBtn = await waitFor(() => screen.getByText('View on Map'));
    fireEvent.press(mapBtn);

    expect(mockPush).toHaveBeenCalledWith('/map?entityTypes=stamps&mode=passport&entry=passport');
  });

  it('deep-links into the country stamps screen when a country is pressed', async () => {
    mockGetPassportMap.mockResolvedValue({ ok: true, data: makePayload() });

    await render(<MyWorldScreen />);

    const country = await waitFor(() => screen.getByText('Japan'));
    fireEvent.press(country);

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/passport/country/[country]',
      params: { country: 'Japan' },
    });
  });

  it('shows an error card and recovers on retry', async () => {
    mockGetPassportMap.mockResolvedValueOnce({ ok: false, message: 'Network error' });

    await render(<MyWorldScreen />);

    await waitFor(() =>
      expect(screen.getByText("Couldn't load your world")).toBeTruthy(),
    );

    // Retry resolves with an empty (but valid) world → empty state.
    mockGetPassportMap.mockResolvedValueOnce({
      ok: true,
      data: { countries: [], cities: [], markers: [] },
    });
    fireEvent.press(screen.getByText('Tap to retry'));

    await waitFor(() =>
      expect(screen.getByText('Your world map is empty')).toBeTruthy(),
    );
  });
});
