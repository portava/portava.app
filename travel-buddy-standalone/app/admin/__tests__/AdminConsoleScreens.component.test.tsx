/**
 * Testing-mode admin console screens (WP-21) — rendered behaviour.
 *
 * Run with: pnpm test:component
 *
 * The rule every screen here is held to: a queue that FAILED to load renders
 * as an error with a retry (announced as an alert), and only a queue that
 * loaded with nothing in it renders as empty. A decision leaves its row only
 * after the server confirmed it; a refusal stays on the row with its reason.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — record SDK events for the real session observer.
jest.mock('../../../src/lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners,
    onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
let mockRole = 'admin';

jest.mock('../../../src/services/apiToken', () => ({
  ...jest.requireActual('../../../src/services/apiToken'),
  freshToken: jest.fn(async () => require('../../../src/services/__tests__/observedOwnerSessionFixture.ts').observedOwnerAccessToken('operator', 'first')),
}));

jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ isAuthed: mockRole !== 'signed-out', loading: false, roleLoaded: mockRole !== 'pending', role: mockRole, userId: 'operator' }),
}));

jest.mock('../../../src/services/adminConsole', () => ({
  ...jest.requireActual('../../../src/services/adminConsole'),
  listPendingGems: jest.fn(),
  listReportedGems: jest.fn(),
  verifyGem: jest.fn(),
  resolveGemReports: jest.fn(),
  listGuideApplications: jest.fn(),
  setGuideStatus: jest.fn(),
  listLiveScopes: jest.fn(),
  promoteLiveScope: jest.fn(),
  withdrawLiveScope: jest.fn(),
  listUserStamps: jest.fn(),
  awardStamp: jest.fn(),
  revokeUserStamp: jest.fn(),
  restoreUserStamp: jest.fn(),
  listAirportProfiles: jest.fn(),
  listCautionZones: jest.fn(),
  upsertAirportProfile: jest.fn(),
  createCautionZone: jest.fn(),
}));

jest.mock('../../../src/services/adminUsers', () => ({
  ...jest.requireActual('../../../src/services/adminUsers'),
  lookupUser: jest.fn(),
}));

import * as svc from '../../../src/services/adminConsole';
import { lookupUser } from '../../../src/services/adminUsers';
import AdminHiddenGemsScreen from '../hidden-gems';
import AdminLocalGuidesScreen from '../local-guides';
import AdminLiveScopesScreen from '../live-scopes';
import AdminUserStampsScreen from '../user-stamps';
import AdminAirportsScreen from '../airports';
import AdminConsoleScreen from '../console';

const m = svc as unknown as Record<string, jest.Mock>;

const GEM = { id: 'g1', name: 'Quiet courtyard', category: 'garden', city: 'Lisbon', country: 'PT', sensitivity_level: null, submitted_by: 'u9', created_at: '2026-09-01T00:00:00.000Z' };
const GUIDE = { user_id: 'u-guide', guide_level: 0, city_expertise: ['Lisbon'], contribution_count: 2, status: 'applicant', created_at: '2026-09-01T00:00:00.000Z' };
const UID = 'aaaaaaaa-0000-4000-8000-000000000001';
const STAMP = { id: 's1', user_id: UID, stamp_definition_id: 'd1', earned_at: '2026-09-01T00:00:00.000Z', city: 'Lisbon', country: 'PT', source_type: 'admin', is_revoked: false, revoked_at: null, revoked_reason: null, stamp_definitions: { slug: 'lisbon', name: 'Lisbon', stamp_type: 'city' } };

beforeEach(() => {
  jest.clearAllMocks();
  mockRole = 'admin';
  setDiscoveryViewerFromSession('operator');
  seedObservedOwnerSession('operator', 'first');
});

afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
});

describe('Hidden gem review (PLAT-F39)', () => {
  it('a failed queue read is an announced error with a retry — not "no gems"', async () => {
    m.listPendingGems.mockResolvedValueOnce({ ok: false, error: 'HTTP 500' }).mockResolvedValueOnce({ ok: true, data: [] });
    await render(<AdminHiddenGemsScreen />);
    const err = await screen.findByTestId('gems-error');
    expect(err.props.accessibilityRole).toBe('alert');
    expect(screen.queryByTestId('gems-empty')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Try again'));
    await screen.findByTestId('gems-empty');
    expect(m.listPendingGems).toHaveBeenCalledTimes(2);
  });

  it('approve removes the row only after the server recorded it', async () => {
    m.listPendingGems.mockResolvedValue({ ok: true, data: [GEM] });
    m.verifyGem.mockResolvedValue({ ok: true, data: { ok: true } });
    await render(<AdminHiddenGemsScreen />);
    await fireEvent.press(await screen.findByTestId('gem-approve-g1'));
    await waitFor(() => expect(screen.queryByTestId('gem-pending-g1')).toBeNull());
    expect(m.verifyGem).toHaveBeenCalledWith('g1', 'approved', undefined);
  });

  it('a refused approval stays on the row with its reason', async () => {
    m.listPendingGems.mockResolvedValue({ ok: true, data: [GEM] });
    m.verifyGem.mockResolvedValue({ ok: false, error: 'Gem not found' });
    await render(<AdminHiddenGemsScreen />);
    await fireEvent.press(await screen.findByTestId('gem-reject-g1'));
    await screen.findByText('Not recorded: Gem not found');
    expect(screen.getByTestId('gem-pending-g1')).toBeTruthy();
    expect(m.verifyGem).toHaveBeenCalledWith('g1', 'rejected', undefined);
  });

  it('the Reported tab reads its own queue and resolves reports', async () => {
    m.listPendingGems.mockResolvedValue({ ok: true, data: [] });
    m.listReportedGems.mockResolvedValue({ ok: true, data: [{ id: 'g2', name: 'Loud bar', category: null, city: 'Porto', country: 'PT', report_count: 3, status: 'active', updated_at: '2026-09-02T00:00:00.000Z' }] });
    m.resolveGemReports.mockResolvedValue({ ok: true, data: { ok: true } });
    await render(<AdminHiddenGemsScreen />);
    const chosen = () => ['gems-tab-pending', 'gems-tab-reported'].filter((id) => screen.getByTestId(id).props.accessibilityState.selected);
    await screen.findByTestId('gems-tab-reported');
    expect(chosen()).toEqual(['gems-tab-pending']);
    await fireEvent.press(await screen.findByTestId('gems-tab-reported'));
    expect(chosen()).toEqual(['gems-tab-reported']);
    await fireEvent.press(await screen.findByTestId('gem-dismiss-g2'));
    await waitFor(() => expect(screen.queryByTestId('gem-reported-g2')).toBeNull());
    expect(m.resolveGemReports).toHaveBeenCalledWith('g2', 'dismissed');
  });
});

describe('Local guides (PLAT-F38)', () => {
  it('a failed read is an error, not "no applications"', async () => {
    m.listGuideApplications.mockResolvedValue({ ok: false, error: 'HTTP 503' });
    await render(<AdminLocalGuidesScreen />);
    await screen.findByTestId('guides-error');
    expect(screen.queryByTestId('guides-empty')).toBeNull();
  });

  it('approve sets the applicant active and the row leaves on success', async () => {
    m.listGuideApplications.mockResolvedValue({ ok: true, data: [GUIDE] });
    m.setGuideStatus.mockResolvedValue({ ok: true, data: { ok: true } });
    await render(<AdminLocalGuidesScreen />);
    await fireEvent.press(await screen.findByTestId('guide-approve-u-guide'));
    await screen.findByTestId('guides-done');
    expect(screen.queryByTestId('guide-u-guide')).toBeNull();
    expect(m.setGuideStatus).toHaveBeenCalledWith('u-guide', 'active');
  });

  it('a refusal keeps the row', async () => {
    m.listGuideApplications.mockResolvedValue({ ok: true, data: [GUIDE] });
    m.setGuideStatus.mockResolvedValue({ ok: false, error: 'This user has no local guide profile' });
    await render(<AdminLocalGuidesScreen />);
    await fireEvent.press(await screen.findByTestId('guide-decline-u-guide'));
    await screen.findByText('Not changed: This user has no local guide profile');
    expect(screen.getByTestId('guide-u-guide')).toBeTruthy();
    expect(m.setGuideStatus).toHaveBeenCalledWith('u-guide', 'demoted');
  });
});

describe('Live-label scopes (SEN-F06)', () => {
  it('a closed admin surface is shown as the server said it, never as "no scopes"', async () => {
    m.listLiveScopes.mockResolvedValue({ ok: false, error: 'intel_live_scope_admin_surface_enabled is off; the intel live-scope admin surface is closed' });
    await render(<AdminLiveScopesScreen />);
    await screen.findByText(/admin surface is closed/);
    expect(screen.queryByTestId('scopes-empty')).toBeNull();
  });

  it('says which of the two lists is shown, not only by the filled button', async () => {
    m.listLiveScopes.mockResolvedValue({ ok: true, data: [] });
    await render(<AdminLiveScopesScreen />);
    await screen.findByTestId('scopes-empty');
    const chosen = () => ['scopes-active', 'scopes-all'].filter((id) => screen.getByTestId(id).props.accessibilityState.selected);
    expect(chosen()).toEqual(['scopes-active']);
    await fireEvent.press(screen.getByTestId('scopes-all'));
    expect(chosen()).toEqual(['scopes-all']);
    expect(screen.getByTestId('promote-submit').props.accessibilityState).not.toHaveProperty('selected', expect.any(Boolean));
  });

  it('the form refuses a promotion without a reason before any request', async () => {
    m.listLiveScopes.mockResolvedValue({ ok: true, data: [] });
    await render(<AdminLiveScopesScreen />);
    await screen.findByTestId('scopes-empty');
    await fireEvent.changeText(screen.getByTestId('promote-claim'), 'crowd_level');
    await fireEvent.press(screen.getByTestId('promote-submit'));
    await screen.findByTestId('promote-error');
    expect(m.promoteLiveScope).not.toHaveBeenCalled();
  });

  it('a valid promotion is sent and the list re-read', async () => {
    m.listLiveScopes.mockResolvedValue({ ok: true, data: [] });
    m.promoteLiveScope.mockResolvedValue({ ok: true, data: { scopeKey: '|crowd_level', action: 'promoted', expiresAt: '2026-10-13T00:00:00.000Z' } });
    await render(<AdminLiveScopesScreen />);
    await screen.findByTestId('scopes-empty');
    await fireEvent.changeText(screen.getByTestId('promote-claim'), 'crowd_level');
    await fireEvent.changeText(screen.getByTestId('promote-reasoning'), 'test city');
    await fireEvent.press(screen.getByTestId('promote-submit'));
    await screen.findByTestId('scopes-notice');
    const body = m.promoteLiveScope.mock.calls[0][0];
    expect(body.zoneId).toBeNull();
    expect(body.claimType).toBe('crowd_level');
    expect(m.listLiveScopes).toHaveBeenCalledTimes(2);
  });

  it('withdraw needs a reason', async () => {
    m.listLiveScopes.mockResolvedValue({ ok: true, data: [{ scope_key: 'z1|crowd_level', zone_id: 'z1', claim_type: 'crowd_level', promoted_at: '2026-09-01T00:00:00.000Z', expires_at: '2026-10-01T00:00:00.000Z', withdrawn_at: null, withdrawn_reason: null, note: null, state: 'active' }] });
    await render(<AdminLiveScopesScreen />);
    await fireEvent.press(await screen.findByTestId('scope-withdraw-z1|crowd_level'));
    await screen.findByText('Give a reason to withdraw.');
    expect(m.withdrawLiveScope).not.toHaveBeenCalled();
  });
});

describe('User stamps (PASS-F23)', () => {
  it('a user id loads their stamps; revoke needs a reason, then re-reads', async () => {
    m.listUserStamps.mockResolvedValue({ ok: true, data: { stamps: [STAMP], total: 1 } });
    m.revokeUserStamp.mockResolvedValue({ ok: true, data: { revoked: true, reason: 'revoked' } });
    await render(<AdminUserStampsScreen />);
    await fireEvent.changeText(screen.getByTestId('stamps-query'), UID);
    await fireEvent.press(screen.getByTestId('stamps-find'));
    await fireEvent.press(await screen.findByTestId('stamp-revoke-s1'));
    await screen.findByText('A reason is required for every stamp action.');
    expect(m.revokeUserStamp).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByTestId('stamps-reason'), 'test award');
    await fireEvent.press(screen.getByTestId('stamp-revoke-s1'));
    await screen.findByText('Revoked.');
    expect(m.revokeUserStamp).toHaveBeenCalledWith('s1', 'test award', expect.any(Function));
    expect(m.listUserStamps).toHaveBeenCalledTimes(2);
    expect(lookupUser).not.toHaveBeenCalled();
  });

  it('a @handle is looked up first; a failed stamp read is an error, not "no stamps"', async () => {
    (lookupUser as jest.Mock).mockResolvedValue({ ok: true, data: { profile: { id: UID, handle: 'maria', display_name: null } } });
    m.listUserStamps.mockResolvedValue({ ok: false, error: 'HTTP 500' });
    await render(<AdminUserStampsScreen />);
    await fireEvent.changeText(screen.getByTestId('stamps-query'), '@maria');
    await fireEvent.press(screen.getByTestId('stamps-find'));
    await screen.findByTestId('stamps-error');
    expect(screen.queryByTestId('stamps-empty')).toBeNull();
    expect(lookupUser).toHaveBeenCalledWith({ handle: 'maria' });
    expect(m.listUserStamps).toHaveBeenCalledWith(UID);
  });

  it('an award the engine declines is shown as not awarded', async () => {
    m.listUserStamps.mockResolvedValue({ ok: true, data: { stamps: [], total: 0 } });
    m.awardStamp.mockResolvedValue({ ok: true, data: { awarded: false, reason: 'definition_not_found' } });
    await render(<AdminUserStampsScreen />);
    await fireEvent.changeText(screen.getByTestId('stamps-query'), UID);
    await fireEvent.press(screen.getByTestId('stamps-find'));
    await screen.findByTestId('stamps-empty');
    await fireEvent.changeText(screen.getByTestId('stamps-reason'), 'test');
    await fireEvent.changeText(screen.getByTestId('stamps-slug'), 'nope');
    await fireEvent.press(screen.getByTestId('stamps-award'));
    await screen.findByText('Not awarded: definition not found.');
  });
});

describe('Airports (LAY-F16)', () => {
  it('a failed profile read is an error with a retry, not "no airports"', async () => {
    m.listAirportProfiles.mockResolvedValue({ ok: false, error: 'Airport profiles could not be listed. Please try again.' });
    await render(<AdminAirportsScreen />);
    await screen.findByTestId('airports-error');
    expect(screen.queryByTestId('airports-empty')).toBeNull();
  });

  it('an empty table invites adding the test airport; the form validates before sending', async () => {
    m.listAirportProfiles.mockResolvedValue({ ok: true, data: [] });
    await render(<AdminAirportsScreen />);
    await screen.findByTestId('airports-empty');
    await fireEvent.changeText(screen.getByTestId('airport-iata'), 'LIS');
    await fireEvent.press(screen.getByTestId('airport-save'));
    await screen.findByTestId('airport-form-error');
    expect(m.upsertAirportProfile).not.toHaveBeenCalled();
  });

  it('selecting an airport reads its caution zones', async () => {
    m.listAirportProfiles.mockResolvedValue({ ok: true, data: [{ id: 'p1', iata_code: 'LIS', name: 'Lisbon', city: 'Lisbon', country: 'Portugal', country_code: 'PT', timezone: 'Europe/Lisbon', lat: 38.77, lng: -9.13, verified: true }] });
    m.listCautionZones.mockResolvedValue({ ok: true, data: [] });
    await render(<AdminAirportsScreen />);
    await fireEvent.press(await screen.findByTestId('airport-select-LIS'));
    await screen.findByTestId('zones-empty');
    expect(m.listCautionZones).toHaveBeenCalledWith('LIS');
    const chosen = () => screen.getAllByTestId(/^zone-type-/).filter((button) => button.props.accessibilityState.selected);
    expect(chosen()).toHaveLength(1);
    const other = screen.getAllByTestId(/^zone-type-/).find((button) => !button.props.accessibilityState.selected)!.props.testID;
    await fireEvent.press(screen.getByTestId(other));
    expect(chosen().map((button) => button.props.testID)).toEqual([other]);
  });
});

describe('Testing console hub', () => {
  it('lists its screens and names the API-only surfaces', async () => {
    await render(<AdminConsoleScreen />);
    for (const id of ['hidden-gems', 'local-guides', 'live-scopes', 'user-stamps', 'airports', 'appeals']) {
      expect(screen.getByTestId(`console-${id}`)).toBeTruthy();
    }
    expect(screen.getByTestId('console-api-only')).toBeTruthy();
  });
});

describe('Stamp correction authority', () => {
  const other = 'bbbbbbbb-0000-4000-8000-000000000002';
  const loaded = { ok: true, data: { stamps: [STAMP], total: 1 } };
  const select = async (q = UID) => {
    await fireEvent.changeText(screen.getByTestId('stamps-query'), q);
    await fireEvent.press(screen.getByTestId('stamps-find'));
  };
  const prepare = async () => {
    m.listUserStamps.mockResolvedValue(loaded);
    await render(<AdminUserStampsScreen />);
    await select();
    await screen.findByTestId('stamp-s1');
    await fireEvent.changeText(screen.getByTestId('stamps-reason'), 'private correction');
  };

  it.each(['pending', 'member', 'signed-out'])('hides the console and stamp actions for %s', async role => {
    mockRole = role;
    const view = await render(<AdminConsoleScreen />);
    expect(screen.queryByTestId('console-api-only')).toBeNull();
    await view.rerender(<AdminUserStampsScreen />);
    expect(screen.queryByTestId('stamps-query')).toBeNull();
  });

  it('discards the reason and target on role loss', async () => {
    await prepare();
    mockRole = 'member';
    await screen.rerender(<AdminUserStampsScreen />);
    expect(screen.queryByTestId('stamp-s1')).toBeNull();
    mockRole = 'admin';
    await screen.rerender(<AdminUserStampsScreen />);
    expect(screen.queryByTestId('stamps-reason')).toBeNull();
  });

  it('cannot carry a reason, award slug or visible row into a different account lookup', async () => {
    await prepare();
    await fireEvent.changeText(screen.getByTestId('stamps-slug'), 'old');
    m.listUserStamps.mockResolvedValue({ ok: true, data: { stamps: [], total: 0 } });
    await select(other);
    await screen.findByTestId('stamps-empty');
    expect(screen.getByTestId('stamps-reason').props.value).toBe('');
    expect(screen.getByTestId('stamps-slug').props.value).toBe('');
  });

  it('ignores an older list response after switching targets', async () => {
    let finish!: (x: unknown) => void;
    m.listUserStamps.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce({ ok: true, data: { stamps: [], total: 0 } });
    await render(<AdminUserStampsScreen />);
    await select();
    await screen.findByTestId('stamps-loading');
    await select(other);
    await screen.findByTestId('stamps-empty');
    await act(async () => { finish(loaded); });
    expect(screen.queryByTestId('stamp-s1')).toBeNull();
    expect(screen.getByTestId('stamps-empty')).toBeTruthy();
  });

  it('clears the last record when the next search fails', async () => {
    await prepare();
    (lookupUser as jest.Mock).mockResolvedValueOnce({ ok: false, error: 'Unknown person' });
    await select('@other');
    await screen.findByTestId('stamps-find-error');
    expect(screen.queryByTestId('stamp-s1')).toBeNull();
    expect(screen.queryByTestId('stamps-award')).toBeNull();
  });

  it('cannot confirm a revoked stamp when the receipt names no revocation', async () => {
    await prepare();
    m.revokeUserStamp.mockResolvedValueOnce({ ok: true, data: { revoked: false } });
    await fireEvent.press(screen.getByTestId('stamp-revoke-s1'));
    expect(screen.queryByText('Revoked.')).toBeNull();
    expect(screen.queryByTestId('stamp-revoke-s1')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Try again'));
    await screen.findByTestId('stamp-s1');
    expect(m.revokeUserStamp).toHaveBeenCalledTimes(1);
  });

  it('treats a missing award id as uncertain and never repeats it on reload', async () => {
    await prepare();
    m.awardStamp.mockResolvedValueOnce({ ok: true, data: { awarded: true } });
    await fireEvent.changeText(screen.getByTestId('stamps-slug'), 'lisbon');
    await fireEvent.press(screen.getByTestId('stamps-award'));
    expect(screen.queryByTestId('stamps-notice')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Try again'));
    expect(m.awardStamp).toHaveBeenCalledTimes(1);
  });

  it('shows a restore only on confirmation and reads back the corrected row', async () => {
    m.listUserStamps.mockResolvedValueOnce({ ok: true, data: { stamps: [{ ...STAMP, is_revoked: true }], total: 1 } });
    m.restoreUserStamp.mockResolvedValueOnce({ ok: true, data: { restored: true } });
    await prepare();
    await fireEvent.press(screen.getByTestId('stamp-restore-s1'));
    expect(m.restoreUserStamp).toHaveBeenCalledWith('s1', 'private correction', expect.any(Function));
    await screen.findByText('Restored.');
    expect(screen.getByTestId('stamp-revoke-s1')).toBeTruthy();
  });

  it('dismisses the record when the server refuses admin access', async () => {
    await prepare();
    m.revokeUserStamp.mockResolvedValueOnce({ ok: false, error: 'forbidden', denied: true });
    await fireEvent.press(screen.getByTestId('stamp-revoke-s1'));
    expect(screen.queryByTestId('stamp-s1')).toBeNull();
    expect(screen.queryByTestId('stamps-reason')).toBeNull();
  });

  it('serializes stamp decisions until the reply and the readback', async () => {
    await prepare();
    let finish!: (x: unknown) => void;
    m.revokeUserStamp.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    m.awardStamp.mockResolvedValue({ ok: true, data: { awarded: false, reason: 'declined' } });
    await fireEvent.changeText(screen.getByTestId('stamps-slug'), 'lisbon');
    await fireEvent.press(screen.getByTestId('stamp-revoke-s1'));
    await fireEvent.press(screen.getByTestId('stamps-award'));
    await act(async () => { finish({ ok: true, data: { revoked: true } }); });
    expect(m.awardStamp).not.toHaveBeenCalled();
    expect(m.revokeUserStamp).toHaveBeenCalledTimes(1);
    expect(m.listUserStamps).toHaveBeenCalledTimes(2);
  });

  it('retires the correction on replacement of the same operator session', async () => {
    await prepare();
    await act(async () => { emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('operator', 'new-session')); });
    expect(screen.queryByTestId('stamp-s1')).toBeNull();
    expect(screen.queryByTestId('stamps-reason')).toBeNull();
  });
});

describe('Stamp correction through the session-bound client', () => {
  const api = process.env.EXPO_PUBLIC_API_BASE_URL;
  const originalFetch = global.fetch;
  const id = 'bbbbbbbb-0000-4000-8000-000000000007';
  const actual = jest.requireActual('../../../src/services/adminConsole');
  const lookup = jest.requireActual('../../../src/services/adminUsers').lookupUser;
  const token = require('../../../src/services/apiToken.ts').freshToken;
  const calls: { url: string; body?: unknown }[] = [];
  let revoked = false;

  beforeEach(() => {
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
    (lookupUser as jest.Mock).mockImplementation(lookup);
    for (const key of ['listUserStamps', 'awardStamp', 'revokeUserStamp', 'restoreUserStamp']) {
      m[key].mockReset().mockImplementation(actual[key]);
    }
    calls.length = 0;
    revoked = false;
    global.fetch = jest.fn(async (url: string, init: RequestInit) => {
      const request = { url, body: init.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(request);
      if (url.endsWith('/revoke')) {
        revoked = true;
        throw new Error('Lost reply');
      }
      if (url.endsWith('/restore')) revoked = false;
      const data = url.includes('?handle=') ? { profile: { id: UID, handle: 'traveler' } }
        : url.endsWith('/restore') ? { restored: true, reason: 'restored' }
        : { stamps: [{ ...STAMP, id, is_revoked: revoked }], total: 1 };
      return { ok: true, status: 200, json: async () => data };
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    if (api === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
    else process.env.EXPO_PUBLIC_API_BASE_URL = api;
    global.fetch = originalFetch;
  });

  async function openStamp() {
    await render(<AdminUserStampsScreen />);
    await fireEvent.changeText(screen.getByTestId('stamps-query'), '@traveler');
    await fireEvent.press(screen.getByTestId('stamps-find'));
    await screen.findByTestId(`stamp-revoke-${id}`);
    await fireEvent.changeText(screen.getByTestId('stamps-reason'), ' review ');
  }

  it('reads back a lost revocation once and restores the same stamp with a fresh reason', async () => {
    await openStamp();
    await fireEvent.press(screen.getByTestId(`stamp-revoke-${id}`));
    await screen.findByTestId('stamps-error');
    expect(screen.queryByText('Revoked.')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Try again'));
    await screen.findByTestId(`stamp-restore-${id}`);
    expect(screen.getByTestId('stamps-reason').props.value).toBe('');
    await fireEvent.changeText(screen.getByTestId('stamps-reason'), 'correction');
    await fireEvent.press(screen.getByTestId(`stamp-restore-${id}`));
    await screen.findByText('Restored.');
    await screen.findByTestId(`stamp-revoke-${id}`);
    const base = 'https://api.test/api/admin';
    const list = { url: `${base}/stamps/users/${UID}/stamps` };
    expect(calls).toEqual([
      { url: base + '/users?handle=traveler' }, list,
      { url: `${base}/stamps/${id}/revoke`, body: { reason: 'review' } }, list,
      { url: `${base}/stamps/${id}/restore`, body: { reason: 'correction' } }, list,
    ]);
  });

  it('never sends a stamp change from a retired session during refresh', async () => {
    await openStamp();
    token.mockImplementationOnce(async () => {
      const next = observedOwnerSession('operator', 'different');
      emitObservedAuthEvent('SIGNED_IN', next);
      return next.access_token;
    });
    await fireEvent.press(screen.getByTestId(`stamp-revoke-${id}`));
    await waitFor(() => expect(screen.queryByTestId('stamps-reason')).toBeNull());
    expect(calls.filter(c => c.body !== undefined)).toEqual([]);
  });
});
