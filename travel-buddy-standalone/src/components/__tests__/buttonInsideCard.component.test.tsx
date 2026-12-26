/** VoiceOver takes a card that can be pressed as one element, so the button inside it is offered as an action of the card. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { PlaceCard } from '../cards/PlaceCard.tsx';
import { LivePulseCard } from '../map/LivePulseCard.tsx';
import type { LivePulseItem } from '../../services/livePulse.ts';

jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

/** The actions VoiceOver reads out for a card, after its name. */
const actions = (card: RegExp) => screen.getByLabelText(card).props.accessibilityActions?.map((a: { label: string }) => a.label);
const choose = (card: RegExp) => fireEvent(screen.getByLabelText(card), 'accessibilityAction', { nativeEvent: { actionName: screen.getByLabelText(card).props.accessibilityActions[0].name } });

it('a place: its button', async () => {
  const save = jest.fn(), open = jest.fn();
  await render(<PlaceCard id="p" name="Rooftop Bar" category="Bar" onPress={open} primaryAction={{ label: 'Save', onPress: save }} />);
  expect(actions(/^Rooftop Bar/)).toEqual(['Save']);
  await choose(/^Rooftop Bar/);
  expect([save.mock.calls.length, open.mock.calls.length]).toEqual([1, 0]);
});

it('a place without a button: no action', async () => {
  await render(<PlaceCard id="p" name="Rooftop Bar" category="Bar" onPress={() => {}} />);
  expect(actions(/^Rooftop Bar/)).toBeUndefined();
});

it('something going on near you: taking it away', async () => {
  const gone = jest.fn(), open = jest.fn();
  const item = { id: 'x', item_type: 'hidden_gem', item_id: 'g1', status_label: 'Nearby', title: 'Night market', reason_labels: [] } as unknown as LivePulseItem;
  await render(<LivePulseCard items={[item]} onDeepLink={open} onDismiss={gone} />);
  expect(actions(/^Nearby: Night market/)).toEqual(['Dismiss this update']);
  await choose(/^Nearby: Night market/);
  expect([gone.mock.calls, open.mock.calls]).toEqual([[[item]], []]);
});
