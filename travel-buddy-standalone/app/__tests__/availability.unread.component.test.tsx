/**
 * The availability editor and the week it saves.
 *
 * Saving replaces the whole week on the server. A week that could not be read
 * used to look like an empty one, and one tap on Save stored that emptiness
 * over what the person had set. The store also kept the week of the account
 * before for whoever signed in next on the same phone.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Pressable, Text } from 'react-native';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import AvailabilityScreen from '../availability.tsx';
import { AvailabilityProvider, useAvailabilityStore } from '../../src/context/AvailabilityStore.tsx';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) },
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
type MockSession = { isAuthed: boolean; configured: boolean; userId: string | null };
let mockSession: MockSession = { isAuthed: true, configured: true, userId: 'ana' };
const mockListeners = new Set<() => void>();
// NOTE: intentionally exhaustive — who is signed in is all the store and the page read; like the real one it tells every reader of a change.
jest.mock('../../src/context/SessionContext', () => ({
  useSession: () => jest.requireActual('react').useSyncExternalStore(
    (tell: () => void) => { mockListeners.add(tell); return () => { mockListeners.delete(tell); }; },
    () => mockSession,
  ),
}));
// NOTE: intentionally exhaustive — the service only needs a token here.
jest.mock('../../src/services/apiToken', () => ({ freshToken: async () => 'token' }));
jest.mock('../../src/lib/supabase', () => ({ ...jest.requireActual('../../src/lib/supabase'), isSupabaseConfigured: true }));

const FAILED = 'Your availability could not be loaded. Nothing you saved was changed.';
const LOADING = 'Loading your availability';
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body }) as unknown as Response;
const week = (weeklyDays: Record<string, string[]>, more: object = {}) =>
  answer(200, { weeklyDays, openToMeet: false, strictMode: false, quickStatus: null, ...more });
function later() {
  let give!: (value: Response) => void;
  return { promise: new Promise<Response>((resolve) => { give = resolve; }), give };
}

const realFetch = globalThis.fetch;
const origin = process.env.EXPO_PUBLIC_API_BASE_URL;
const read = jest.fn<Promise<Response>, []>();
const write = jest.fn<Promise<Response>, [unknown]>();
beforeEach(() => {
  read.mockReset();
  write.mockReset().mockImplementation(async (body) => week((body as { weeklyDays: Record<string, string[]> }).weeklyDays));
  mockSession = { isAuthed: true, configured: true, userId: 'ana' };
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
  globalThis.fetch = (async (_url: string, init?: RequestInit) =>
    init?.method === 'PATCH' ? write(JSON.parse(String(init.body))) : read()) as unknown as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  if (origin === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = origin;
});

async function signIn(userId: string | null) {
  await act(async () => { mockSession = { ...mockSession, isAuthed: userId !== null, userId }; mockListeners.forEach((tell) => tell()); });
}
const App = ({ page = true }: { page?: boolean }) => <AvailabilityProvider>{page ? <AvailabilityScreen /> : null}</AvailabilityProvider>;
const cell = (name: string) => screen.getByRole('checkbox', { name });
const isFree = (name: string) => cell(name).props.accessibilityState.checked as boolean;

describe('the availability editor', () => {
  it('offers nothing to change or save before the saved week is there', async () => {
    const first = later();
    read.mockReturnValue(first.promise);
    await render(<App />);
    expect(screen.getByLabelText(LOADING)).toBeTruthy();
    expect(screen.queryByText('Weekly rhythm')).toBeNull();
    expect(screen.queryByText('Save')).toBeNull();
    await act(async () => { first.give(week({ fri: ['evening'] })); });
    expect(isFree('Fri evening')).toBe(true);
    expect(isFree('Sat evening')).toBe(false);
    expect(screen.queryByLabelText(LOADING)).toBeNull();
  });

  it.each([
    ['no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a server in trouble', () => Promise.resolve(answer(503, { error: 'degraded_unavailable', message: 'x' }))],
  ])('says so after %s, and a retry brings the saved week back into what is saved', async (_how, fail) => {
    read.mockImplementation(fail);
    await render(<App />);
    await screen.findByText(FAILED);
    expect(screen.queryByText('Save')).toBeNull();
    expect(screen.queryByText('No weekly availability set yet.')).toBeNull();

    read.mockImplementation(async () => week({ fri: ['evening'] }, { openToMeet: true }));
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(isFree('Fri evening')).toBe(true));
    await fireEvent.press(cell('Sat morning'));
    await fireEvent.press(screen.getByText('Save'));
    await screen.findByText('Saved!');
    expect(write.mock.calls).toEqual([[{ weeklyDays: { fri: ['evening'], sat: ['morning'] }, openToMeet: true }]]);
  });

  it('asks again when it is opened after the read at the start of the app failed', async () => {
    read.mockResolvedValueOnce(answer(503, {}));
    const view = await render(<App page={false} />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    read.mockImplementation(async () => week({ mon: ['late'] }));
    await view.rerender(<App />);
    await waitFor(() => expect(isFree('Mon late')).toBe(true));
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it('keeps a change that was made while the week was being read again', async () => {
    read.mockResolvedValueOnce(week({ fri: ['evening'] }));
    const view = await render(<App page={false} />);
    const again = later();
    read.mockReturnValue(again.promise);
    await view.rerender(<App />);
    await fireEvent.press(cell('Sat morning'));
    await act(async () => { again.give(week({ fri: ['evening'] })); });
    expect(isFree('Sat morning')).toBe(true);
    await fireEvent.press(screen.getByText('Save'));
    await screen.findByText('Saved!');
    expect(write).toHaveBeenCalledWith({ weeklyDays: { fri: ['evening'], sat: ['morning'] }, openToMeet: false });
  });

  it('CONTROL: takes over the newer week when nothing was changed meanwhile', async () => {
    read.mockResolvedValueOnce(week({ fri: ['evening'] }));
    const view = await render(<App page={false} />);
    read.mockImplementation(async () => week({ sun: ['morning'] }));
    await view.rerender(<App />);
    await waitFor(() => expect(isFree('Sun morning')).toBe(true));
    expect(isFree('Fri evening')).toBe(false);
  });

  it('no longer shows a quick status that has ended', async () => {
    const selected = () => screen.getByRole('button', { name: /Free now/ }).props.accessibilityState.selected as boolean;
    read.mockResolvedValueOnce(week({}, { quickStatus: { status: 'free_now', expiresAt: '2027-01-01T00:00:00Z' } }));
    const view = await render(<App page={false} />);
    const again = later();
    read.mockReturnValue(again.promise);
    await view.rerender(<App />);
    expect(selected()).toBe(true);
    await act(async () => { again.give(week({})); });
    expect(selected()).toBe(false);
  });
});

describe('another person on the same phone', () => {
  it('never sees the week of the one before, and saves only their own', async () => {
    read.mockImplementation(async () => week({ fri: ['evening'] }, { openToMeet: true }));
    await render(<App />);
    expect(isFree('Fri evening')).toBe(true);

    // Ana's own newest read is still under way when Ben signs in.
    const ben = later();
    read.mockReturnValue(ben.promise);
    await signIn('ben');
    expect(screen.queryByText('Weekly rhythm')).toBeNull();
    expect(screen.queryByText('Open to meet, shown on your Passport.')).toBeNull();
    expect(screen.getByLabelText(LOADING)).toBeTruthy();

    await act(async () => { ben.give(week({ mon: ['late'] })); });
    expect(isFree('Fri evening')).toBe(false);
    expect(isFree('Mon late')).toBe(true);
    await fireEvent.press(screen.getByText('Save'));
    await screen.findByText('Saved!');
    expect(write.mock.calls).toEqual([[{ weeklyDays: { mon: ['late'] }, openToMeet: false }]]);
  });

  it('does not get an answer that was meant for the one before', async () => {
    const ana = later();
    read.mockReturnValue(ana.promise);
    await render(<App />);
    const ben = later();
    read.mockReturnValue(ben.promise);
    await signIn('ben');
    await act(async () => { ana.give(week({ fri: ['evening'] })); });
    expect(screen.getByLabelText(LOADING)).toBeTruthy();
    await act(async () => { ben.give(week({})); });
    expect(isFree('Fri evening')).toBe(false);
  });

  it('sees nothing of a save of the one before that ends late', async () => {
    read.mockImplementation(async () => week({ fri: ['evening'] }));
    await render(<App />);
    const saved = later();
    write.mockReturnValue(saved.promise);
    await act(async () => { void fireEvent.press(screen.getByText('Save')); });
    expect(write).toHaveBeenCalledTimes(1);
    await signIn('ben');
    await act(async () => { saved.give(answer(500, { message: 'Ana could not be saved' })); });
    expect(screen.queryByText('Ana could not be saved')).toBeNull();
    expect(screen.getByText('Save')).toBeTruthy();
  });
});

describe('the store behind it', () => {
  function Probe() {
    const { save, saveError, loading, loadFailed, availability, quickStatus } = useAvailabilityStore();
    const [said, setSaid] = React.useState<boolean | null>(null);
    return (
      <>
        <Text testID="state">{JSON.stringify({ loading, loadFailed, said, saveError, quickStatus, openToMeet: availability.openToMeet, days: availability.weekly?.days })}</Text>
        <Pressable testID="save" onPress={() => { void save().then(setSaid); }} />
      </>
    );
  }
  const state = () => JSON.parse(String(screen.getByTestId('state').props.children)) as Record<string, unknown>;

  it('sends nothing while the week was not read, and says why', async () => {
    read.mockReturnValue(later().promise);
    await render(<AvailabilityProvider><Probe /></AvailabilityProvider>);
    expect(state()).toMatchObject({ loading: true, loadFailed: false });
    await fireEvent.press(screen.getByTestId('save'));
    expect(write).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ said: false, saveError: 'Your saved availability has not been loaded, so nothing was changed.' });
  });

  it('holds nothing of the one before for whoever signs in next, and sends nothing before their week is read', async () => {
    read.mockResolvedValueOnce(week({ fri: ['evening'] }, { openToMeet: true, quickStatus: { status: 'free_now', expiresAt: null } }));
    await render(<AvailabilityProvider><Probe /></AvailabilityProvider>);
    await waitFor(() => expect(state()).toMatchObject({ loading: false, days: { fri: ['evening'] }, openToMeet: true, quickStatus: 'free_now' }));
    read.mockReturnValue(later().promise);
    await signIn('ben');
    expect(state()).toMatchObject({ loading: true, days: {}, openToMeet: false, quickStatus: null });
    await fireEvent.press(screen.getByTestId('save'));
    expect(write).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ said: false });
  });

  it('keeps the week it knows when reading it again fails', async () => {
    read.mockResolvedValueOnce(week({ fri: ['evening'] }));
    const view = await render(<App page={false} />);
    read.mockImplementation(async () => answer(503, {}));
    await view.rerender(<App />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(FAILED)).toBeNull();
    expect(isFree('Fri evening')).toBe(true);
  });

  it('asks for nothing, and waits for nothing, while nobody is signed in', async () => {
    mockSession = { isAuthed: false, configured: true, userId: null };
    await render(<AvailabilityProvider><Probe /></AvailabilityProvider>);
    expect(read).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ loading: false, loadFailed: false });
  });
});
