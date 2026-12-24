/**
 * Two people compare these digits by eye, so they must stand below each other. "monospace" is the name of a font
 * family on Android only: an iPhone does not know it and takes its ordinary font. Jest runs as an iPhone.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import { SafetyNumberScreen } from '../SafetyNumberScreen.tsx';

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
// NOTE: intentionally exhaustive — the number comes from native code (MLS) that jest does not have.
jest.mock('../../lib/mlsSession.ts', () => ({ deriveSafetyNumberForThread: async () => '1234567890'.repeat(6) }));
// NOTE: intentionally exhaustive — the key store is native as well and is not asked here.
jest.mock('../../lib/cryptoIdentity.ts', () => ({ getIdentityPublicKey: async () => null }));

it('the safety number is in a fixed-width font that an iPhone has', async () => {
  const ui = await render(<SafetyNumberScreen peerName="Bea" threadId="t1" onDismiss={() => {}} />);
  const rows = await ui.findAllByText('12345 67890');
  expect(rows).toHaveLength(6);
  for (const row of rows) expect(['Courier', 'Courier New', 'Menlo']).toContain(StyleSheet.flatten(row.props.style).fontFamily);
});
