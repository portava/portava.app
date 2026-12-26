/** @jest-environment node */
/**
 * A settings row shows its whole text. Several rows carry the terms a person
 * agrees to by the switch beside them; on a phone they ended in "Your identity
 * and…".
 */
import React from 'react';
import { describe, expect, it, jest } from '@jest/globals';
import { StyleSheet } from 'react-native';
import { render } from '@testing-library/react-native';
import { FieldHint, SettingsRow, ToggleRow } from '../SettingsUI.tsx';

const TITLE = 'Let combined results that include my signals be shown to others';
const TERMS = 'On — Your Quick Signals count toward aggregated intelligence. Your identity and exact place are never part of what others see, and you can take this back at any time.';

describe('settings rows', () => {
  it('neither the title nor the terms of a switch have a line limit', async () => {
    const { getByText } = await render(<ToggleRow title={TITLE} subtitle={TERMS} value onValueChange={jest.fn()} />);
    expect(getByText(TITLE).props.numberOfLines).toBeUndefined();
    expect(getByText(TERMS).props.numberOfLines).toBeUndefined();
  });
  it('the same holds for a row that opens something', async () => {
    const { getByText } = await render(<SettingsRow title={TITLE} subtitle={TERMS} onPress={jest.fn()} />);
    expect(getByText(TERMS).props.numberOfLines).toBeUndefined();
  });
  it('a hint on the card itself keeps the same distance from its edge as the rows', async () => {
    const { getByText } = await render(<><FieldHint inRow>On the card</FieldHint><FieldHint>In a field</FieldHint></>);
    expect((StyleSheet.flatten(getByText('On the card').props.style) as { paddingHorizontal?: number }).paddingHorizontal).toBeGreaterThanOrEqual(16);
    expect((StyleSheet.flatten(getByText('In a field').props.style) as { paddingHorizontal?: number }).paddingHorizontal).toBeUndefined();
  });
});
