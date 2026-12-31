import React from 'react';
import { AccessibilityInfo, StyleSheet } from 'react-native';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import { observedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import UpdatePassword from '../update-password';
import { moveTo, photoIsThere } from './photoGoesUp.ts';
import { observeRecovery, presentRecovery, recoverySnapshot, submitRecovery } from '../../../src/services/passwordRecovery.ts';
import { authedClient, supabase } from '../../../src/lib/supabase.ts';

const mockReplace = jest.fn();
// NOTE: intentionally exhaustive — only navigation and insets are native.
jest.mock('expo-router', () => ({ router: { replace: (...args: unknown[]) => mockReplace(...args) } }));
// NOTE: intentionally exhaustive — the screen reads only these insets.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
// NOTE: intentionally exhaustive — synthetic SDK session events, transport and acknowledgements only.
jest.mock('../../../src/lib/supabase.ts', () => {
  const listeners = new Set<unknown>();
  const auth = {
    listeners,
    onAuthStateChange(listener: unknown) {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
    getSession: jest.fn(), setSession: jest.fn(), exchangeCodeForSession: jest.fn(),
    updateUser: jest.fn(), signOut: jest.fn(),
  };
  return { supabase: { auth }, isSupabaseConfigured: true, authedClient: jest.fn() };
});

const auth = jest.mocked(supabase.auth);
const listeners = (auth as unknown as { listeners: Set<(event: AuthChangeEvent, session: Session | null) => void> }).listeners;
function session(name: string, id = name): Session {
  return { ...observedOwnerSession(name, id), expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'synthetic' };
}
const update = jest.fn();
const verify = jest.fn();
const openForm = jest.fn();
let active: Session | null;
let recovery: ReturnType<typeof observeRecovery>;
function emit(event: AuthChangeEvent, next: Session | null) {
  active = next;
  for (const listener of [...listeners]) listener(event, next);
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  active = null;
  openForm.mockImplementation(() => presentRecovery(active?.user.id ?? null));
  recovery = observeRecovery(openForm);
  verify.mockReset().mockImplementation(async () => ({ data: { session: active }, error: null }));
  update.mockReset().mockResolvedValue({ data: { user: { id: 'alex' } }, error: null });
  jest.mocked(authedClient).mockReturnValue({ auth: { setSession: verify, updateUser: update } } as unknown as ReturnType<typeof authedClient>);
  auth.signOut.mockImplementation(async () => {
    emit('SIGNED_OUT', null);
    return { error: null };
  });
  auth.getSession.mockImplementation(async () => active
    ? { data: { session: active }, error: null } : { data: { session: null }, error: null });
});
afterEach(async () => { await act(async () => { recovery.dispose(); }); jest.useRealTimers(); });

it('does not treat an ordinary session or a later sign-in as password recovery', async () => {
  active = session('alex');
  const ui = await render(<UpdatePassword />);
  await act(async () => { emit('SIGNED_IN', session('sam')); });
  expect(ui.queryByLabelText('New password')).toBeNull();
  await act(async () => { jest.advanceTimersByTime(5000); });
  await fireEvent.press(ui.getByLabelText('Go to forgot password'));
  expect(mockReplace).toHaveBeenCalledWith({ pathname: '/(auth)/sign-in', params: { mode: 'forgot-password' } });
  expect(update).not.toHaveBeenCalled();
});

it.each(['sam', 'alex', null])('retires the reset form on a new session for %s or logout', async name => {
  const ui = await render(<UpdatePassword />);
  await act(async () => { emit('PASSWORD_RECOVERY', session('alex')); });
  expect(ui.getByLabelText('New password')).toBeTruthy();
  await act(async () => {
    if (name) emit('SIGNED_IN', session(name, 'different-session'));
    else emit('SIGNED_OUT', null);
  });
  expect(ui.queryByLabelText('New password')).toBeNull();
  expect(auth.updateUser).not.toHaveBeenCalled();
});

async function filledForm() {
  const ui = await render(<UpdatePassword />);
  await act(async () => { emit('PASSWORD_RECOVERY', session('alex')); });
  for (const field of ['New password', 'Confirm new password']) {
    await fireEvent.changeText(ui.getByLabelText(field), 'synthetic-input');
  }
  return ui;
}

it('opens after a verified implicit exchange, without accepting an unrelated PKCE response', async () => {
  auth.setSession.mockImplementationOnce(async () => {
    const first = session('alex');
    emit('SIGNED_IN', first);
    return { data: { session: first, user: first.user }, error: null };
  });
  await recovery.handleLink('travelbuddy://update-password#type=recovery&access_token=a&refresh_token=r');
  expect(openForm).toHaveBeenCalledTimes(1);
  const ui = await render(<UpdatePassword />);
  expect(ui.getByLabelText('New password')).toBeTruthy();
  auth.exchangeCodeForSession.mockImplementationOnce(async () => {
    const other = session('sam');
    emit('SIGNED_IN', other);
    return { data: { session: other, user: other.user, redirectType: null }, error: null };
  });
  await act(async () => { await recovery.handleLink('travelbuddy://update-password?code=other'); });
  expect(openForm).toHaveBeenCalledTimes(1);
  expect(ui.queryByLabelText('New password')).toBeNull();
});

it('waits for the recovery code acknowledgement and ignores a duplicate while exchanging', async () => {
  let finish!: () => void;
  auth.exchangeCodeForSession.mockImplementationOnce(async () => {
    const first = session('alex');
    emit('PASSWORD_RECOVERY', first);
    await new Promise<void>(resolve => { finish = resolve; });
    return { data: { session: first, user: first.user, redirectType: 'recovery' }, error: null };
  });
  const url = 'travelbuddy://update-password?code=synthetic';
  const waiting = recovery.handleLink(url);
  await recovery.handleLink(url);
  await waitFor(() => expect(auth.exchangeCodeForSession).toHaveBeenCalledTimes(1));
  expect(openForm).not.toHaveBeenCalled();
  finish();
  await waiting;
  expect(auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
  expect(openForm).toHaveBeenCalledTimes(1);
  expect(recoverySnapshot().phase).toBe('ready');
});

it('refuses a different session taking over during the code exchange', async () => {
  auth.exchangeCodeForSession.mockImplementationOnce(async () => {
    const first = session('alex');
    emit('PASSWORD_RECOVERY', first);
    emit('SIGNED_IN', session('sam'));
    return { data: { session: first, user: first.user, redirectType: 'recovery' }, error: null };
  });
  await recovery.handleLink('travelbuddy://update-password?code=synthetic');
  expect(openForm).not.toHaveBeenCalled();
  expect(recoverySnapshot().phase).toBe('expired');
});

it('expires at the original deadline even after a refresh for the same session', async () => {
  jest.setSystemTime(1800000000000);
  const ui = await render(<UpdatePassword />);
  await act(async () => {
    emit('PASSWORD_RECOVERY', { ...session('alex'), expires_at: 1800000001 });
    emit('TOKEN_REFRESHED', session('alex'));
  });
  await act(async () => { jest.advanceTimersByTime(999); });
  expect(ui.getByLabelText('New password')).toBeTruthy();
  await act(async () => { jest.advanceTimersByTime(1); });
  expect(ui.getByRole('header', { name: 'Link expired' })).toBeTruthy();
  expect(update).not.toHaveBeenCalled();
});

it('stops before submitting if session storage changed without an event', async () => {
  const ui = await filledForm();
  active = session('alex','other');
  await fireEvent.press(ui.getByLabelText('Update password'));
  expect(update).not.toHaveBeenCalled();
  expect(ui.getByRole('header', { name: 'Link expired' })).toBeTruthy();
});

it('does not submit to either account after switching during verification', async () => {
  const ui = await filledForm();
  verify.mockImplementationOnce(async () => {
    const previous = active;
    emit('SIGNED_IN', session('sam'));
    return { data: { session: previous }, error: null };
  });
  await fireEvent.press(ui.getByLabelText('Update password'));
  expect(update).not.toHaveBeenCalled();
  expect(auth.signOut).not.toHaveBeenCalled();
});

it('accepts only one pending submit and ignores its late acknowledgement after a switch', async () => {
  const ui = await filledForm();
  let finish!: () => void;
  update.mockImplementationOnce(async () => {
    await new Promise<void>(resolve => { finish = resolve; });
    return { data: { user: { id: 'alex' } }, error: null };
  });
  const grant = recoverySnapshot().grant!;
  let first!: Promise<void>;
  await act(async () => {
    first = submitRecovery(grant, 'synthetic-input');
    await submitRecovery(grant, 'duplicate-input');
  });
  expect(update).toHaveBeenCalledTimes(1);
  expect(auth.updateUser).not.toHaveBeenCalled();
  expect(ui.getByLabelText('Update password').props.accessibilityState.busy).toBe(true);
  expect(ui.queryByRole('header', { name: 'Password updated!' })).toBeNull();
  await act(async () => { emit('SIGNED_IN', session('sam')); finish(); await first; });
  expect(auth.signOut).not.toHaveBeenCalled();
  expect(ui.queryByRole('header', { name: 'Password updated!' })).toBeNull();
  expect(mockReplace).not.toHaveBeenCalled();
});

it('withholds success on a mismatched acknowledgement', async () => {
  const ui = await filledForm();
  update.mockResolvedValueOnce({ data: { user: { id: 'sam' } }, error: null });
  await fireEvent.press(ui.getByLabelText('Update password'));
  expect(ui.getByRole('header', { name: 'Link expired' })).toBeTruthy();
  expect(auth.signOut).not.toHaveBeenCalled();
});

it('retries sign-out separately, never resubmits, and cancels the redirect if a new account arrives', async () => {
  const ui = await filledForm();
  auth.signOut.mockRejectedValueOnce(new Error('interrupted'));
  await fireEvent.press(ui.getByLabelText('Update password'));
  expect(ui.getByRole('header', { name: 'Password updated!' })).toBeTruthy();
  await fireEvent.press(ui.getByText('Retry sign out'));
  expect(update).toHaveBeenCalledTimes(1);
  expect(auth.signOut).toHaveBeenCalledTimes(2);
  await act(async () => { emit('SIGNED_IN', session('sam')); jest.advanceTimersByTime(2500); });
  expect(mockReplace).not.toHaveBeenCalled();
});

it('requires a matching acknowledgement before signing out and returning to sign-in', async () => {
  const ui = await filledForm();
  update.mockResolvedValueOnce({ data: { user: null }, error: null });
  await fireEvent.press(ui.getByLabelText('Update password'));
  expect(ui.getByText(/not confirmed/)).toBeTruthy();
  expect(auth.signOut).not.toHaveBeenCalled();
  await fireEvent.press(ui.getByLabelText('Update password'));
  expect(ui.getByRole('header', { name: 'Password updated!' })).toBeTruthy();
  expect(auth.signOut).toHaveBeenCalledTimes(1);
  await act(async () => { jest.advanceTimersByTime(2500); });
  expect(mockReplace).toHaveBeenCalledWith('/(auth)/sign-in');
});

it('invalidates a previous reset if a new recovery link is refused', async () => {
  const ui = await filledForm();
  await act(async () => { await recovery.handleLink('travelbuddy://update-password?error=access_denied'); });
  expect(ui.queryByLabelText('New password')).toBeNull();
  expect(ui.getByRole('header', { name: 'Link expired' })).toBeTruthy();
  expect(update).not.toHaveBeenCalled();
});

it('survives the account gate unmount before the form has been presented', async () => {
  openForm.mockImplementationOnce(() => {});
  const initial = await render(<UpdatePassword />);
  await act(async () => { emit('PASSWORD_RECOVERY', session('alex')); });
  expect(initial.queryByLabelText('New password')).toBeNull();
  await initial.unmount();
  expect(presentRecovery('sam')).toBe(false);
  expect(presentRecovery('alex')).toBe(true);
  expect(presentRecovery('alex')).toBe(false);
  const shown = await render(<UpdatePassword />);
  expect(shown.getByLabelText('New password')).toBeTruthy();
  await shown.unmount();
  expect(presentRecovery('alex')).toBe(false);
  expect(update).not.toHaveBeenCalled();
});

it('retires a pending reset if the session changes before the account gate opens', () => {
  openForm.mockImplementationOnce(() => {});
  emit('PASSWORD_RECOVERY', session('alex'));
  emit('SIGNED_IN', session('alex', 'replacement'));
  expect(presentRecovery('alex')).toBe(false);
  expect(recoverySnapshot().phase).toBe('expired');
});

it('does not keep a reset grant after the user leaves and later reopens the screen', async () => {
  const ui = await filledForm();
  await ui.unmount();
  const reopened = await render(<UpdatePassword />);
  expect(reopened.queryByLabelText('New password')).toBeNull();
  expect(update).not.toHaveBeenCalled();
});

describe('Accessible password update feedback', () => {
  afterEach(() => { jest.restoreAllMocks(); });
  it('announces each repeated local mismatch and each unconfirmed update without speaking the password', async () => {
    const say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
    const ui = await filledForm();
    const press = () => fireEvent.press(ui.getByRole('button', { name: 'Update password' }));
    await fireEvent.changeText(ui.getByLabelText('Confirm new password'), 'different-input');
    await press();
    await press();
    expect(ui.getByRole('alert').props.accessibilityLiveRegion).toBe('assertive');
    expect(update).not.toHaveBeenCalled();
    await fireEvent.changeText(ui.getByLabelText('Confirm new password'), 'synthetic-input');
    update.mockResolvedValue({ data: { user: null }, error: null });
    await press();
    await press();
    expect(say.mock.calls.map(([message]) => message)).toEqual([
      'Passwords do not match.', 'Passwords do not match.',
      'The password update was not confirmed. Please try again.',
      'The password update was not confirmed. Please try again.',
    ]);
    expect(auth.signOut).not.toHaveBeenCalled();
  });
});

it('provides separate full touch targets to show and hide each password', async () => {
  const ui = await filledForm();
  const secret = (field: string) => ui.getByLabelText(field).props.secureTextEntry;
  for (const [field, suffix] of [['New password', 'password'], ['Confirm new password', 'confirm password']] as const) {
    const other = field === 'New password' ? 'Confirm new password' : 'New password';
    expect(secret(field)).toBe(true);
    const show = ui.getByRole('button', { name: 'Show ' + suffix });
    expect(StyleSheet.flatten(show.props.style)).toMatchObject({ width: 48, height: 48 });
    await fireEvent.press(show);
    expect(secret(field)).toBe(false);
    expect(secret(other)).toBe(true);
    await fireEvent.press(ui.getByRole('button', { name: 'Hide ' + suffix }));
    expect(secret(field)).toBe(true);
  }
});

it('puts paper and a dark clock over the form once the photograph has gone up', async () => {
  const ui = await filledForm();
  await photoIsThere(ui);
  await moveTo(ui.getByLabelText('New password'), 300);
  expect(ui.queryByTestId('clock-ground')).toBeNull();
  await moveTo(ui.getByLabelText('New password'), 301);
  expect(ui.getByTestId('clock-ground')).toBeTruthy();
});
