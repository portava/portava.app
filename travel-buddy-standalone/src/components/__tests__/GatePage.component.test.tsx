/**
 * The headline of a gate. Its last word may hang at the angle of the logo only where the message is neutral: a
 * restriction, a refusal and an account that is gone are said in one still sentence.
 */
import React from 'react';
import { Dimensions, StyleSheet, Text } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { AccountStatusGate } from '../AccountStatusGate.tsx';
import { GatePage } from '../GatePage.tsx';

// NOTE: intentional stub: the gate over the real provider is in AccountStatusGate.falseAuthWall.
const mockSession = { isAuthed: true, accountStatus: null as string | null, accountStatusLoaded: true, statusRefusal: null as string | null,
  reactivateUntil: null, selfRecoverableUntil: null, signOut: jest.fn(), refreshAccountStatus: jest.fn() };
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => mockSession }));
// NOTE: intentionally exhaustive: the module reaches the API client, and nothing is pressed here.
jest.mock('../../services/profile.ts', () => ({ reactivateAccount: jest.fn(), cancelAccountDeletion: jest.fn() }));

const gate = () => render(<AccountStatusGate><Text>Private app</Text></AccountStatusGate>);

it.each([
  ['Your account is restricted', { accountStatus: null, statusRefusal: 'forbidden' }],
  ["Couldn't verify your account", { accountStatus: null, statusRefusal: 'unauthenticated' }],
  ["Couldn't verify your account", { accountStatus: null, statusRefusal: null }],
  ['Your profile is deleted', { accountStatus: 'pending_deletion', statusRefusal: null }],
  ['Your account was permanently deleted', { accountStatus: 'deleted', statusRefusal: null }],
])('"%s" stands still: one text, and the heading of the page', async (title, state) => {
  Object.assign(mockSession, state);
  await gate();
  expect(screen.getByText(title)).toBe(screen.getByRole('header', { name: title }));
});

it('CONTROL: a neutral headline hangs, and is still one heading for a screen reader', async () => {
  Object.assign(mockSession, { accountStatus: 'deactivated', statusRefusal: null });
  await gate();
  expect(screen.getByText('deactivated')).toBeTruthy();
  expect(screen.queryByText('Your account is deactivated')).toBeNull();
  expect(screen.getAllByRole('header', { name: 'Your account is deactivated' })).toHaveLength(1);
});

it('waits with a name for the spinner, and shows nothing of the app', async () => {
  Object.assign(mockSession, { accountStatusLoaded: false });
  await gate();
  expect(screen.getByLabelText('Loading')).toBeTruthy();
  expect(screen.queryByText('Private app')).toBeNull();
});

it('the reason comes before the buttons', async () => {
  await render(<GatePage title="Your account is restricted" foot={<Text>Foot</Text>}><Text>Reason</Text></GatePage>);
  expect(screen.getAllByText(/^(Reason|Foot)$/).map(node => node.props.children)).toEqual(['Reason', 'Foot']);
});

it('in a low window the headline gives way, and the buttons follow the words', async () => {
  const phone = { window: Dimensions.get('window'), screen: Dimensions.get('screen') };
  const size = () => StyleSheet.flatten(screen.getByRole('header').props.style).fontSize as number;
  const inScroll = () => { let at = screen.getByText('Foot').parent; while (at && !/ScrollView/.test(String(at.type))) at = at.parent; return Boolean(at); };
  const page = <GatePage title="Your account is restricted" foot={<Text>Foot</Text>}><Text>Reason</Text></GatePage>;
  try {
    Dimensions.set({ ...phone, window: { width: 375, height: 812, scale: 2, fontScale: 1 } });
    const tall = await render(page);
    const large = size();
    expect(inScroll()).toBe(false);
    await tall.unmount();
    Dimensions.set({ ...phone, window: { width: 740, height: 360, scale: 2, fontScale: 1 } });
    await render(page);
    expect(size()).toBeLessThan(large);
    expect(inScroll()).toBe(true);
  } finally { Dimensions.set(phone); }
});
