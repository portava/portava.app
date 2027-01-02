/**
 * The place above a conversation: safety has a part of its own, so nothing that is scrolled below it can carry a call
 * for help out of sight, and the ordinary strips give up their room first.
 */
import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { render, screen, within } from '@testing-library/react-native';
import { StripPlace } from '../ui/StripPlace.tsx';

describe('StripPlace', () => {
  it('keeps safety apart from the strips that scroll', async () => {
    await render(<StripPlace urgent safety={<Text>Haruka asked for help</Text>}><Text>2 shared plans</Text></StripPlace>);
    expect(within(screen.getByTestId('telegraph-safety-place')).getByText('Haruka asked for help')).toBeTruthy();
    expect(within(screen.getByTestId('telegraph-strips')).queryByText('Haruka asked for help')).toBeNull();
    expect(within(screen.getByTestId('telegraph-strips')).getByText('2 shared plans')).toBeTruthy();
  });

  it('takes the room it needs from the strips before it takes any from safety', async () => {
    await render(<StripPlace urgent safety={<Text>Help</Text>}><Text>Plans</Text></StripPlace>);
    const shrink = (id: string) => Number(StyleSheet.flatten(screen.getByTestId(id).parent?.props.style)?.flexShrink);
    expect(shrink('telegraph-strips')).toBeGreaterThanOrEqual(1000 * shrink('telegraph-safety-place'));
  });

  it('draws no empty place for safety while there is no conversation yet', async () => {
    await render(<StripPlace><Text>Plans</Text></StripPlace>);
    expect(screen.queryByTestId('telegraph-safety-place')).toBeNull();
  });

  it.each([
    ['the direct conversation', '../../../../app/messages/[id].tsx'],
    ['the trip and circle conversation', '../../../components/GroupChatScreen.tsx'],
  ])('%s hands its safety bar to that part', (_name, path) => {
    const { readFileSync } = require('node:fs');
    const { join } = require('node:path');
    const source: string = readFileSync(join(__dirname, path), 'utf8');
    expect(source).toMatch(/<StripPlace urgent=\{safetyQuiet\} safety=\{[^\n]*<SafetyModeBar /);
    expect(source.match(/<SafetyModeBar /g)).toHaveLength(1);
    // and the failed page, on which only the messages are missing, keeps a call for help in sight
    expect(source).toMatch(/\{(id|thread\?\.id) \? <SafetyWithoutMessages threadId=\{(id|thread\.id)\} \/> : null\}/);
  });
});
