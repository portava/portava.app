/**
 * The application to become a Buddy asks twelve questions on one page, so whatever leaves the page takes every answer
 * with it: the swipe, Android's back button and, on the first question, the button in the header. They ask first, from
 * the moment a question was answered and left behind until the application is sent.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

let guarded = false;
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  usePreventRemove: (unsaved: boolean) => { guarded = unsaved; },
}));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { back: jest.fn(), push: jest.fn(), replace: jest.fn(), canGoBack: () => true }, useLocalSearchParams: () => ({}) }));
jest.mock('../../../src/services/rentABuddy', () => ({
  ...jest.requireActual('../../../src/services/rentABuddy'),
  submitApplication: jest.fn(async () => ({ ok: true, data: {} })), getLaunchStatus: jest.fn(async () => ({ ok: false, error: 'not_found' })),
  getMyBuddyProfile: jest.fn(async () => ({ ok: true, data: { profile: null } })), getProfileChecklist: jest.fn(async () => ({ ok: true, data: { items: [], allComplete: true } })),
  getTrainingChecklist: jest.fn(async () => ({ ok: true, data: { items: [], allCompleted: true, allComplete: true } })),
  getMyApplication: jest.fn(async () => ({ ok: true, data: { application: { displayName: 'Ana', city: 'Hanoi', categories: ['food'], languages: ['English'], motivation: 'x', bio: 'I know every market hall and noodle shop here.' } } })),
}));

import { submitApplication } from '../../../src/services/rentABuddy';
import Apply from '../become/apply';

const settle = () => act(async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0)); });
const onward = async () => { await fireEvent.press(screen.getByText('Continue')); await settle(); };

it('asks before the answers are left, also back on the first question, and no longer once they are sent', async () => {
  await render(<Apply />); await settle();
  expect(screen.getByText('1 of 12')).toBeTruthy();
  expect(guarded).toBe(false);

  await onward(); await onward();
  expect(screen.getByText('3 of 12')).toBeTruthy();
  expect(guarded).toBe(true);
  for (let i = 0; i < 2; i += 1) { await fireEvent.press(screen.getByLabelText('Back')); await settle(); }
  expect(screen.getByText('1 of 12')).toBeTruthy();
  expect(guarded).toBe(true);

  for (let i = 0; i < 10; i += 1) await onward();
  expect(screen.getByText('11 of 12')).toBeTruthy();
  await onward(); // the first policy is not accepted yet
  expect(screen.getByText('11 of 12')).toBeTruthy();
  await fireEvent.press(screen.getAllByRole('checkbox').at(-1)!); await onward();
  await fireEvent.press(screen.getByText('Submit application')); await settle();
  expect(submitApplication).not.toHaveBeenCalled(); // nor is the second one by the first
  await fireEvent.press(screen.getAllByRole('checkbox').at(-1)!);
  await fireEvent.press(screen.getByText('Submit application')); await settle();
  expect(submitApplication).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Application submitted!')).toBeTruthy();
  expect(guarded).toBe(false);
});
