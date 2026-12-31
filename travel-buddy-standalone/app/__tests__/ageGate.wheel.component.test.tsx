/**
 * The age gate with the phone's own date wheel: a person gets in on the day they turn 18 and not on the day before,
 * and the day that is stored is the one they saw.
 *
 * On the clock of a phone (phoneClock.ts): with Node's own clock this is right also when it is a day off on a phone.
 */
import React from 'react';
import { Text } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { phoneDate, turnWheel, wheelShows, type WheelProps } from '../../src/lib/__tests__/phoneClock.ts';

let mockWheel: WheelProps | null = null;
// NOTE: exhaustive; the real one draws the phone's own wheel. This one keeps what the field gave it.
jest.mock('@react-native-community/datetimepicker', () => ({ __esModule: true, default: (props: WheelProps) => { mockWheel = props; return null; } }));
// NOTE: exhaustive; the real context brings in the Supabase client. A signed-in person is all the gate needs.
jest.mock('../../src/context/SessionContext', () => ({ useSession: () => ({ userId: 'user-abc', isAuthed: true, loading: false, signOut: jest.fn() }) }));
// NOTE: exhaustive; the real service makes calls. The gate uses these two.
jest.mock('../../src/services/profile', () => ({ getMyProfile: jest.fn(async () => ({ ok: true, data: { ageGateRequired: true } })), updateMyProfile: jest.fn(async () => ({ ok: true })) }));
// NOTE: exhaustive; the gate reads and writes one key, and nothing is stored yet.
jest.mock('@react-native-async-storage/async-storage', () => ({ getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) }));

import { AgeGate } from '../../src/components/AgeGate';
import { updateMyProfile } from '../../src/services/profile';

const RealDate = Date, dev = (globalThis as { __DEV__?: boolean }).__DEV__;
let zone = 'UTC';
beforeEach(() => { (globalThis as { __DEV__?: boolean }).__DEV__ = false; (updateMyProfile as jest.Mock).mockClear(); }); // a development build lets everybody in
afterEach(async () => { await cleanup(); globalThis.Date = RealDate; (globalThis as { __DEV__?: boolean }).__DEV__ = dev; });

const press = (text: string) => act(async () => { fireEvent.press(screen.getByText(text)); });
/** The way out of the wheel is the round button in its head, which is named and draws no word. */
const cancel = () => act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Cancel' })); });
const REFUSED = 'You must be at least 18 years old to use this app.';

/** It is 23:30 on 24 December 2026 there. The person turns the wheel to their birth date and confirms it. */
async function giveBirthDate(place: string, now: string, born: string) {
  zone = place; globalThis.Date = phoneDate(place, now);
  await render(<AgeGate><Text>Inside</Text></AgeGate>);
  await act(async () => {});
  await press('Select your date of birth');
  await act(async () => { turnWheel(mockWheel!, zone, born); });
  await press('Done');
}
const openedAgain = async (words: string) => { await press(words); const shown = wheelShows(mockWheel!, zone).slice(0, 10); await cancel(); return shown; };

describe.each([
  ['Europe/Istanbul', '2026-12-24T20:30:00Z'], // an hour behind its clock of today when they were born
  ['Pacific/Apia', '2026-12-24T10:30:00Z'], // on the other side of the date line then
  ['Asia/Ho_Chi_Minh', '2026-12-24T16:30:00Z'],
])('in %s, late in the evening', (place, now) => {
  it('lets a person in who is 18 today, with the birth date they saw', async () => {
    await giveBirthDate(place, now, '2008-12-24');
    expect(await openedAgain('Wed, Dec 24, 2008')).toBe('2008-12-24');
    await press('Confirm and continue');
    expect(updateMyProfile).toHaveBeenCalledWith({ dateOfBirth: '2008-12-24' });
    expect(screen.getByText('Inside')).toBeTruthy();
  });

  it('does not let a person in who is 18 tomorrow', async () => {
    await giveBirthDate(place, now, '2008-12-25');
    expect(await openedAgain('Thu, Dec 25, 2008')).toBe('2008-12-25');
    await press('Confirm and continue');
    expect(updateMyProfile).not.toHaveBeenCalled();
    expect(screen.getByText(REFUSED)).toBeTruthy();
  });
});
