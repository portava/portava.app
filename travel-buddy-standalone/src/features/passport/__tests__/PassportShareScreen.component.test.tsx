/**
 * Component tests for PassportShareScreen — the owner's Share entry (§25).
 *
 * Verifies:
 *   1. It builds the MINIMAL QR projection from the owner's profile and hands it
 *      (plus the @handle and share stats) to PassportQrSheet.
 *   2. Closing the sheet navigates back.
 *   3. It fails soft (no crash) when the profile is unavailable.
 *
 * PassportQrSheet is mocked to a prop-capturing probe so the wiring is asserted
 * without pulling its native SVG / clipboard / image dependencies.
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react-native';
import PassportShareScreen from '../PassportShareScreen.tsx';
import { PassportShareCard } from '../../../components/PassportShareCard.tsx';
import { router } from 'expo-router';

// NOTE: intentionally exhaustive — expo-router needs Expo native navigation
// modules unavailable in jest-expo; stub the members the screen uses.
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) },
}));

// Prop-capturing probe for the QR sheet (real component pulls native SVG/clipboard).
const mockSheetProps: { current: any } = { current: null };
// NOTE: intentional stub — PassportQrSheet's own suite covers its behaviour; here
// it is a probe so the projection/handle wiring can be asserted in isolation.
jest.mock('../PassportQrSheet', () => ({
  PassportQrSheet: (props: any) => {
    mockSheetProps.current = props;
    return null;
  },
}));

// NOTE: intentionally exhaustive — usePassport drives Supabase + the full network
// stack; the screen only reads profile + stamps, injected here.
jest.mock('../../../hooks/usePassport', () => ({
  usePassport: jest.fn(),
}));

let mockInFront = true;
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => mockInFront }));

let mockAuthed = false;
// NOTE: intentionally exhaustive — the screen only asks whether somebody is signed in.
jest.mock('../../../context/SessionContext', () => ({ useSession: () => ({ isAuthed: mockAuthed }) }));

const { usePassport } = require('../../../hooks/usePassport.ts');
const mockUsePassport = usePassport as jest.Mock;
const READ = { sectionLoading: { postcards: false, stamps: false, memories: false }, stampsError: null };

const OWNER = {
  id: 'me',
  name: 'Ana Lopez',
  displayName: 'Ana Lopez',
  handle: 'ana',
  username: 'ana',
  avatarUrl: 'https://cdn/a.jpg',
  verified: true,
  verificationLevel: 'trusted_traveler',
  homeCountry: 'Vietnam',
  interests: ['Food', 'Hiking'],
  tripCount: 4,
  bio: 'Slow traveler',
};

describe('PassportShareScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSheetProps.current = null;
    mockAuthed = false;
    mockInFront = true;
  });

  it('builds the minimal QR projection and passes it + handle to the sheet', async () => {
    mockUsePassport.mockReturnValue({
      profile: OWNER,
      stamps: [{ locked: false }, { locked: true }, { locked: false }],
      loading: false,
      ...READ,
    });

    await render(<PassportShareScreen />);

    const props = mockSheetProps.current;
    expect(props).toBeTruthy();
    expect(props.visible).toBe(true);
    expect(props.username).toBe('ana');
    // Minimal projection: first name only, handle, verification, permitted fields.
    expect(props.projection.firstName).toBe('Ana');
    expect(props.projection.handle).toBe('ana');
    expect(props.projection.verified).toBe(true);
    expect(props.projection.homeCountry).toBe('Vietnam');
    expect(props.projection.interests).toEqual(['Food', 'Hiking']);
    // The full/family name is NEVER part of the projection.
    expect(JSON.stringify(props.projection)).not.toMatch(/Lopez/);
    // Share stats: only unlocked stamps count.
    expect(props.stats.stampCount).toBe(2);
    expect(props.stats.tripCount).toBe(4);
  });

  it('navigates back when the sheet closes', async () => {
    mockUsePassport.mockReturnValue({ profile: OWNER, stamps: [], loading: false, ...READ });

    await render(<PassportShareScreen />);
    mockSheetProps.current.onClose();

    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('shows a sign-in message and no sheet when there is no profile', async () => {
    mockUsePassport.mockReturnValue({ profile: null, stamps: [], loading: false });

    await render(<PassportShareScreen />);

    expect(screen.getByText('Sign in to share your passport.')).toBeTruthy();
    expect(mockSheetProps.current).toBeNull();
  });

  it('tells somebody who is signed in that their passport could not be read, and tries again', async () => {
    const reload = jest.fn();
    mockAuthed = true;
    mockUsePassport.mockReturnValue({ profile: null, stamps: [], loading: false, reload });

    await render(<PassportShareScreen />);

    expect(screen.queryByText('Sign in to share your passport.')).toBeNull();
    expect(screen.getByText('Your passport could not be loaded, so it cannot be shared right now.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Try again'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('does not pass on a passport that the server has refused meanwhile', async () => {
    mockAuthed = true;
    mockSheetProps.current = null;
    mockUsePassport.mockReturnValue({ profile: OWNER, stamps: [], loading: false, error: 'This account is closed.', reload: jest.fn(), ...READ });
    await render(<PassportShareScreen />);
    expect(mockSheetProps.current).toBeNull();
    expect(screen.getByText('Your passport could not be loaded, so it cannot be shared right now.')).toBeTruthy();
  });

  it.each([
    ['while the passport loads', { profile: null, stamps: [], loading: true }],
    ['when it could not be read', { profile: null, stamps: [], loading: false, reload: () => {} }],
  ])('has a title and a way back %s', async (_state, read) => {
    mockAuthed = true;
    mockUsePassport.mockReturnValue(read);
    await render(<PassportShareScreen />);
    expect(screen.getByText('Share Passport')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Go back'));
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('its sheet does not lie over a page that is opened above it', async () => {
    mockUsePassport.mockReturnValue({ profile: OWNER, stamps: [], loading: false, ...READ });
    const view = await render(<PassportShareScreen />);
    expect(mockSheetProps.current.visible).toBe(true);
    mockInFront = false;
    await view.rerender(<PassportShareScreen />);
    expect(mockSheetProps.current.visible).toBe(false);
  });

  it.each([
    ['still loading', { ...READ, sectionLoading: { ...READ.sectionLoading, stamps: true } }, [], null],
    ['unread', { ...READ, stampsError: 'initial' }, [], null],
    ['read, and none', READ, [], 0],
    ['an earlier copy while they load again', { ...READ, sectionLoading: { ...READ.sectionLoading, stamps: true } }, [{ locked: false }], 1],
  ])('stamps %s: the shared picture gets the right number, or none', async (_state, state, stamps, count) => {
    mockUsePassport.mockReturnValue({ profile: OWNER, loading: false, ...state, stamps });
    await render(<PassportShareScreen />);
    expect(mockSheetProps.current.stats.stampCount).toBe(count);
  });
});

describe('PassportShareCard', () => {
  const card = (stampCount: number | null) => (
    <PassportShareCard displayName="Ana" username="ana" avatarUrl={null} tripCount={4} stampCount={stampCount} />
  );

  it('leaves the stamps out while their number is unknown', async () => {
    const view = await render(card(null));
    expect(screen.getByText('Trips')).toBeTruthy();
    expect(screen.queryByText('Stamps')).toBeNull();
    await view.rerender(card(0));
    expect(screen.getByText('Stamps')).toBeTruthy();
    expect(screen.getByText('0')).toBeTruthy();
  });
});
