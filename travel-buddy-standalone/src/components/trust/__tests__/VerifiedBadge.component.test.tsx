/**
 * VerifiedBadge (census-trust TV-0e) — draws only from the server's
 * `identityBadge`, an ink shield (ID) or one filled orange (ID + selfie), and a tap shows the
 * criteria and the not-an-endorsement statement (OD-TRUST-3).
 */
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import {
  VerifiedBadge,
  readIdentityBadge,
  BADGE_TIER_COLOR,
  VERIFIED_BADGE_PUBLIC_CRITERIA,
  VERIFIED_BADGE_PUBLIC_STATEMENT,
} from '../VerifiedBadge.tsx';

describe('VerifiedBadge', () => {
  it('VB1. nothing for null, absent, a legacy boolean or an unknown tier (a badge is a claim)', async () => {
    // MUTATION: accept any truthy badge → the boolean `true` draws a badge → RED.
    for (const badge of [null, undefined, true, { tier: 'gold' }, { verified: true }, 'id']) {
      const ui = await render(<VerifiedBadge badge={badge} />);
      expect(ui.queryByTestId(/^verified-badge-/)).toBeNull();
      await ui.unmount();
    }
    expect(readIdentityBadge({ tier: 'id_selfie' })).toEqual({ tier: 'id_selfie' });
  });

  it('VB2. one shield for an ID check, another for ID + selfie, each with a label that says which', async () => {
    const teal = await render(<VerifiedBadge badge={{ tier: 'id' }} />);
    expect(teal.getByLabelText(/^ID verified\./)).toBeTruthy();
    expect(teal.getByTestId('verified-badge-id')).toBeTruthy();
    await teal.unmount();
    const gold = await render(<VerifiedBadge badge={{ tier: 'id_selfie' }} />);
    expect(gold.getByLabelText(/^ID and selfie verified\./)).toBeTruthy();
    expect(BADGE_TIER_COLOR.id).not.toEqual(BADGE_TIER_COLOR.id_selfie);
  });

  it('VB3. a tap shows every criterion and the statement; nothing offers to buy it', async () => {
    // MUTATION: drop the criteria list from the sheet → RED.
    const ui = await render(<VerifiedBadge badge={{ tier: 'id' }} />);
    expect(ui.queryByTestId('verified-badge-criteria')).toBeNull();
    await act(async () => { fireEvent.press(ui.getByTestId('verified-badge-id')); });
    for (const c of VERIFIED_BADGE_PUBLIC_CRITERIA) expect(ui.getByText(`• ${c}`)).toBeTruthy();
    expect(ui.getByText(VERIFIED_BADGE_PUBLIC_STATEMENT)).toBeTruthy();
    expect(ui.queryByText(/buy|upgrade|premium|get verified/i)).toBeNull();
  });

  it('VB4. a screen reader hears the criteria on the sheet that a press closes, not only "Close"', async () => {
    // The whole sheet is one button, so a label of its own would be read in place of the words in it.
    const ui = await render(<VerifiedBadge badge={{ tier: 'id' }} />);
    await act(async () => { fireEvent.press(ui.getByTestId('verified-badge-id')); });
    const sheet = ui.getByRole('button', { name: new RegExp(VERIFIED_BADGE_PUBLIC_CRITERIA[0].slice(0, 12).replace(/[^\w ]/g, '.')) });
    expect(sheet.props.accessibilityLabel).toBeUndefined();
    expect(sheet.props.accessibilityHint).toBeTruthy();
    await act(async () => { fireEvent.press(sheet); });
    expect(ui.queryByTestId('verified-badge-criteria')).toBeNull();
  });
});
