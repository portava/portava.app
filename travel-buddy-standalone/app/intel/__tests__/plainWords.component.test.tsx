/**
 * The three pages that ask what a place is like speak to a person, not about the software.
 *
 * "Quick Signal", "Structured Moment", "Propose as a claim" and "Your report supersedes the old one" say how the thing
 * is built. Somebody who has just been asked how busy a bar is learns nothing from them.
 *
 * One name stays on purpose. The words a person agrees to are kept with a version and say "Your Quick Signals"
 * (lib/sensing/consentDisclosure): they may not be reworded here. So the page explains that name while it asks.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';

// NOTE: intentionally exhaustive — expo-router's real module needs a navigator.
jest.mock('expo-router', () => ({
  router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true },
  useLocalSearchParams: () => mockParams,
}));
let mockParams: Record<string, string> = {};
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the native haptics module is absent under jest.
jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn().mockResolvedValue(undefined), notificationAsync: jest.fn().mockResolvedValue(undefined),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' }, NotificationFeedbackType: { Success: 'success', Error: 'error', Warning: 'warning' },
}));
// NOTE: intentional stub — flags and Safe Return are not under test here.
jest.mock('../../../src/hooks/useIntelPrompts', () => ({ useIntelPrompts: () => ({ captureEnabled: true, trailEnabled: true, safeReturnActive: false }) }));
const mockGps = jest.fn(), mockAreas = jest.fn();
// NOTE: intentionally exhaustive — the real module loads expo-location natively.
jest.mock('../../../src/services/location', () => ({ getCurrentGps: (...a: unknown[]) => mockGps(...a), reverseGeocodeToPlace: async () => ({ city: 'Da Nang' }) }));
jest.mock('../../../src/services/neighborhoods', () => ({ ...jest.requireActual('../../../src/services/neighborhoods'), fetchCityNeighborhoods: (...a: unknown[]) => mockAreas(...a) }));
const mockSend = jest.fn(), mockPropose = jest.fn(), mockApprove = jest.fn(), mockConfirm = jest.fn(), mockCorrect = jest.fn(), mockTrail = jest.fn();
// NOTE: intentionally exhaustive — the real service does an authed fetch with a native token store.
jest.mock('../../../src/services/intelCapture', () => ({
  submitQuickSignal: (...a: unknown[]) => mockSend(...a), submitWalkIn: jest.fn(), submitMusic: jest.fn(), makeIdempotencyKey: () => 'k',
  proposeClaim: (...a: unknown[]) => mockPropose(...a), approveClaim: (...a: unknown[]) => mockApprove(...a),
  confirmClaim: (...a: unknown[]) => mockConfirm(...a), correctClaim: (...a: unknown[]) => mockCorrect(...a), submitTrailMovement: (...a: unknown[]) => mockTrail(...a),
}));
const mockConsent = jest.fn();
jest.mock('../../../src/services/intelConsent', () => ({ ...jest.requireActual('../../../src/services/intelConsent'), readIntelConsent: (...a: unknown[]) => mockConsent(...a) }));

import MomentScreen from '../moment';
import QuickSignalScreen from '../quick-signal';
import TrailScreen from '../trail';
import { disclosureFor } from '../../../src/lib/sensing/consentDisclosure';

const GRANTED = { enabled: true, consentVersion: 'intel_contributions_v1', consentedAt: '2026-09-01T00:00:00Z', withdrawnAt: null, currentDisclosureVersion: 'intel_contributions_v1' };
const PLACE = { subjectId: '11111111-1111-4111-8111-111111111111', subjectName: 'Cafe Giang' };
const SOFTWARE = /signal|moment|\bclaims?\b|propos|structured|supersede|publish this|follow-up|attach|coarse|\bbuild\b|freetext|free text|live picture/i;

/** Everything on the page, read from the top. */
function words(): string[] {
  const all: string[] = [];
  const walk = (node: unknown): void => {
    if (typeof node === 'string') { all.push(node); return; }
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const one = node as { props?: Record<string, unknown>; children?: unknown[] } | null;
    if (!one) return;
    for (const key of ['accessibilityLabel', 'accessibilityHint']) if (typeof one.props?.[key] === 'string') all.push(one.props[key] as string);
    one.children?.forEach(walk);
  };
  walk(screen.toJSON());
  return all;
}
const plain = () => expect(words().filter((w) => SOFTWARE.test(w))).toEqual([]);
const open = async (page: React.ReactElement) => { await render(page); await act(async () => {}); };
const press = (name: string) => act(async () => { fireEvent.press(screen.getByRole('button', { name })); });
const tap = (id: string) => act(async () => { fireEvent.press(screen.getByTestId(id)); });

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { ...PLACE };
  mockGps.mockResolvedValue({ granted: true, lat: 16.06, lng: 108.22 });
  mockAreas.mockResolvedValue({ areas: [{ name: 'Son Tra' }] });
  mockConsent.mockResolvedValue({ status: 'ok', state: GRANTED });
});
afterEach(cleanup);

describe('what is it like right now', () => {
  it('asks, thanks, and offers to share it', async () => {
    mockSend.mockResolvedValue({ ok: true, observation: { id: 'o1' } });
    await open(<QuickSignalScreen />);
    expect(screen.getByText('What is it like right now?')).toBeTruthy();
    plain();
    await press('Busy');
    expect(screen.getByText('Kept private. It helps other travelers know what it is like there.')).toBeTruthy();
    plain();
  });

  it('names the kind of place and the place under the question, and leads on to where next', async () => {
    mockParams = { ...PLACE, venue: 'restaurant' };
    await open(<QuickSignalScreen />);
    expect(screen.getByText('What is it like right now?')).toBeTruthy();
    expect(screen.getByText('Restaurant · Cafe Giang')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Leaving soon? Where next?' })).toBeTruthy();
    plain();
  });

  it.each([
    ['opened without a place', () => { mockParams = {}; }],
    ['two reports differ', () => { mockParams = { ...PLACE, reason: 'conflict' }; }],
    ['the setting cannot be read', () => { mockConsent.mockResolvedValue({ status: 'unreadable', reason: 'network' }); }],
    ['this version is not connected', () => { mockConsent.mockResolvedValue({ status: 'unreadable', reason: 'not_configured' }); }],
  ])('%s', async (_name, make) => {
    make();
    await open(<QuickSignalScreen />);
    // The button on the page of the place is still called "Share a signal"; it is quoted so that it can be found.
    expect(words().filter((w) => SOFTWARE.test(w.replace('“Share a signal”', '')))).toEqual([]);
  });

  it('keeps the words that are agreed to as they are, and says what they call a Quick Signal', async () => {
    mockConsent.mockResolvedValue({ status: 'ok', state: { ...GRANTED, enabled: false, consentVersion: null, consentedAt: null } });
    await open(<QuickSignalScreen />);
    const said = words(), v1 = disclosureFor('intel_contributions_v1')!;
    for (const sentence of [v1.title, ...v1.paragraphs, v1.footnote]) expect(said).toContain(sentence);
    expect(said).toContain('Quick Signals');
    expect(said).toContain('Your short answers about what a place is like right now');
    expect(said).not.toContain('What is it like right now?');
  });
});

describe('share what you saw', () => {
  it('for a traveler: send, then wait', async () => {
    mockParams = { observationId: 'o1', ...PLACE, claimType: 'crowd.level' };
    mockPropose.mockResolvedValue({ ok: true, claim: { id: 'c1' }, canApprove: false });
    await open(<MomentScreen />);
    plain();
    await press('Send to Rumazi');
    expect(screen.getByText('Waiting to be checked')).toBeTruthy();
    plain();
  });

  it('for somebody who may approve: approve, then answer and correct', async () => {
    mockParams = { observationId: 'o1', ...PLACE, claimType: 'crowd.level' };
    mockPropose.mockResolvedValue({ ok: true, claim: { id: 'c1' }, canApprove: true });
    mockApprove.mockResolvedValue({ ok: true });
    mockConfirm.mockResolvedValue({ ok: true });
    mockCorrect.mockResolvedValue({ ok: true });
    await open(<MomentScreen />);
    await press('Send to Rumazi');
    plain();
    await press('Approve and publish');
    await tap('intel-confirm-agree');
    await press('Packed');
    expect(screen.getByText('Correction sent: Packed.')).toBeTruthy();
    plain();
  });

  it.each([['crowd.level', 'How busy is it now?'], ['crowd.trajectory', 'Is it getting busier or quieter?'], ['queue.wait', 'How long is the line now?'], ['access.walk_in', 'What happens if you walk in without a booking?'], ['music.current', 'What is playing now?']])(
    'asks one question that fits: %s', async (claimType, question) => {
      mockParams = { claimId: 'c1', ...PLACE, claimType };
      await open(<MomentScreen />);
      expect(screen.getByText(`${question} Your answer replaces the old report.`)).toBeTruthy();
      plain();
    });

  // Until now the pills said "Hip_hop" and "<10", and the thank-you for music said "Correction sent: —."
  it.each([['music.current', 'Hip-hop', { genre: 'hip_hop' }], ['music.current', 'No music', { genre: 'none' }], ['queue.wait', '10 to 20 min', { minMinutes: 10, maxMinutes: 20 }], ['crowd.level', 'Good energy', { level: 'moderate' }], ['access.walk_in', 'Turned away', { accepted: false }]])(
    'names the answers as people say them, and repeats the one that was sent: %s, %s', async (claimType, answer, value) => {
      mockParams = { claimId: 'c1', ...PLACE, claimType };
      mockCorrect.mockResolvedValue({ ok: true });
      await open(<MomentScreen />);
      expect(words().filter((w) => /_|<\d|\d\+/.test(w))).toEqual([]);
      await press(answer);
      expect(mockCorrect).toHaveBeenCalledWith('c1', { subjectId: PLACE.subjectId, claimType, value });
      expect(screen.getByText(`Correction sent: ${answer}.`)).toBeTruthy();
    });

  // The kind comes from an address. "constructor" is one that every object of the language knows; it took the page down.
  it.each(['access.dress', 'constructor', 'toString', '__proto__', ''])('a report that cannot be corrected here says so: "%s"', async (claimType) => {
    mockParams = { claimId: 'c1', ...PLACE, claimType };
    await open(<MomentScreen />);
    expect(screen.getByText('Is this still true?')).toBeTruthy();
    expect(screen.getByText('A report like this can’t be corrected here yet.')).toBeTruthy();
    plain();
  });

  it('while an answer is on its way the button says so, and a second tap sends nothing', async () => {
    mockParams = { observationId: 'o1', ...PLACE, claimType: 'crowd.level' };
    let answer!: (value: object) => void;
    mockPropose.mockReturnValue(new Promise((yes) => { answer = yes; }));
    await open(<MomentScreen />);
    await press('Send to Rumazi');
    expect(screen.getByRole('button', { name: 'Send to Rumazi' }).props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    await press('Send to Rumazi');
    expect(mockPropose).toHaveBeenCalledTimes(1);
    mockApprove.mockReturnValue(new Promise(() => {}));
    await act(async () => { answer({ ok: true, claim: { id: 'c1' }, canApprove: true }); });
    await press('Approve and publish');
    await press('Approve and publish');
    expect(mockApprove).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Approve and publish' }).props.accessibilityState).toMatchObject({ busy: true });
  });

  it.each(['propose', 'confirm'])('a failure says what did not happen: %s', async (what) => {
    mockParams = what === 'propose' ? { observationId: 'o1', ...PLACE } : { claimId: 'c1', ...PLACE };
    mockPropose.mockResolvedValue({ ok: false, code: 'db_error', error: 'x' });
    mockConfirm.mockResolvedValue({ ok: false, code: 'db_error', error: 'x' });
    await open(<MomentScreen />);
    await (what === 'propose' ? press('Send to Rumazi') : tap('intel-confirm-agree'));
    expect(screen.getByText(/^This could not be sent/)).toBeTruthy();
    plain();
  });
});

describe('where next', () => {
  it.each([
    ['areas to choose from', () => {}],
    ['opened without a place', () => { mockParams = {}; }],
    ['no location', () => { mockGps.mockResolvedValue({ granted: false, lat: null, lng: null }); }],
    ['no areas', () => { mockAreas.mockResolvedValue({ areas: [] }); }],
    ['areas that did not load', () => { mockAreas.mockResolvedValue(null); }],
  ])('%s', async (_name, make) => {
    make();
    await open(<TrailScreen />);
    plain();
  });

  it('says that the question is off when the server says so', async () => {
    mockTrail.mockResolvedValue({ ok: false, code: 'feature_disabled' });
    await open(<TrailScreen />);
    await tap('intel-trail-area-Son Tra');
    expect(screen.getByText('This question is turned off right now.')).toBeTruthy();
    plain();
  });

  it('keeps what it says about privacy', async () => {
    mockTrail.mockResolvedValue({ ok: true });
    await open(<TrailScreen />);
    expect(screen.getByText(/never your exact location/)).toBeTruthy();
    await tap('intel-trail-area-Son Tra');
    expect(screen.getByText('Thanks. Headed to Son Tra. Counted privately, only toward crowd trends.')).toBeTruthy();
  });

  it('promises no more than the server keeps: a private answer is counted, without a name', async () => {
    await open(<TrailScreen />);
    expect(screen.queryByText(/Kept to yourself|Nothing is shared/)).toBeNull();
    // In the list of choices, and under it for the one that is chosen.
    expect(screen.getAllByText('Never shown to anyone. Like every answer, it counts toward crowd trends.')).toHaveLength(2);
    expect(screen.getByTestId('intel-visibility-private').props.accessibilityHint).toBe('Default. Never shown to anyone. Like every answer, it counts toward crowd trends.');
  });
});
