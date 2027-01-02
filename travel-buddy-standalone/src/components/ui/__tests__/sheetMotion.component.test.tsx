/** A sheet slides up, and only fades where the person asked the phone for less motion. */
import React from 'react';
import { AccessibilityInfo, Text } from 'react-native';
import { render, screen, waitFor } from '@testing-library/react-native';
import { PortavaSheet } from '../PortavaSheet.tsx';
import { ConfirmSheet } from '../ConfirmSheet.tsx';

// NOTE: intentionally exhaustive — the insets come from native code that Jest has not.
jest.mock('react-native-safe-area-context', () => {
  const React = require('react');
  return { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }), SafeAreaInsetsContext: React.createContext(null) };
});

const motionOf = (text: string) => {
  let node = screen.getByText(text).parent;
  while (node && node.props.animationType === undefined) node = node.parent;
  return node?.props.animationType;
};
const sheets = (
  <>
    <PortavaSheet visible onClose={() => {}}><Text>In the sheet</Text></PortavaSheet>
    <ConfirmSheet visible title="End this layover?" onConfirm={() => {}} onCancel={() => {}} />
  </>
);

afterEach(() => { jest.restoreAllMocks(); });

it('slides by default', async () => {
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
  await render(sheets);
  await waitFor(() => expect(motionOf('In the sheet')).toBe('slide'));
  expect(motionOf('End this layover?')).toBe('slide');
});

it('fades with reduced motion', async () => {
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  await render(sheets);
  await waitFor(() => expect(motionOf('In the sheet')).toBe('fade'));
  expect(motionOf('End this layover?')).toBe('fade');
});
