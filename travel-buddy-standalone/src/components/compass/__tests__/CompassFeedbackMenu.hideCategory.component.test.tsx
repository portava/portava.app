/**
 * "Hide this category" and "Mute #topic" in the ⋯ menu of a card.
 *
 * Every card of that category goes at once, also on another list; the choice is saved as one list entry;
 * Undo takes it back; a refused save brings the cards back and says so.
 */
import React from 'react';
import { Text, View } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { CompassFeedbackMenu } from '../CompassFeedbackMenu.tsx';
import { HiddenChoiceToast } from '../HiddenChoiceToast.tsx';
import { MediaMoreMenu } from '../../media/MediaMoreMenu.tsx';
import { _resetHiddenChoices, isHiddenCard, useHiddenChoices, type HideableCard } from '../../../services/hiddenChoices.ts';
import { patchCompassPreferences } from '../../../services/compass.ts';
import { setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

jest.mock('../../../services/compass.ts', () => ({
  ...jest.requireActual('../../../services/compass.ts'), patchCompassPreferences: jest.fn(), postCompassAnalyticsEvent: jest.fn(), postCompassFeedback: jest.fn(async () => ({ ok: true })),
}));
jest.mock('../../../services/messagingOwnerRequest.ts', () => ({
  ...jest.requireActual('../../../services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => ({ ownerId: 'me', sessionId: 's', isCurrent: () => true }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: jest.fn() }, useFocusEffect: jest.fn(), useIsFocused: () => true }));
jest.mock('../../../hooks/useIsOnScreen.ts', () => ({ ...jest.requireActual('../../../hooks/useIsOnScreen.ts'), useIsOnScreen: () => () => true }));

const save = patchCompassPreferences as jest.Mock;
const CARDS: Array<HideableCard & { name: string }> = [
  { name: 'Neon Bar', category: 'Nightlife' },
  { name: 'Club Nine', category: 'nightlife' },
  { name: 'Night market', category: 'food', topics: ['streetfood', 'Cheap Eats'] },
  { name: 'A place', category: 'place' },
];

function List() {
  const hidden = useHiddenChoices();
  return (
    <View>
      {CARDS.filter((card) => !isHiddenCard(hidden, card)).map((card) => (
        <View key={card.name}>
          <Text>{card.name}</Text>
          <CompassFeedbackMenu recommendationId={card.name} itemType="place" category={card.category ?? undefined} hideable={card} />
        </View>
      ))}
    </View>
  );
}
const show = () => render(<><List /><List /><HiddenChoiceToast /></>);
const seen = (name: string) => screen.queryAllByText(name).length;
const menuOf = (index: number) => fireEvent.press(screen.getAllByRole('button', { name: 'More options' })[index]!);

beforeEach(() => { setDiscoveryViewerFromSession('me'); _resetHiddenChoices(); save.mockReset().mockResolvedValue({ ok: true }); });

it('hides every card of the category at once, on both lists, and saves the one entry', async () => {
  let answered!: (answer: unknown) => void;
  save.mockReturnValue(new Promise((resolve) => { answered = resolve; }));
  await show();
  await menuOf(0);
  await fireEvent.press(screen.getByText('Hide this category (nightlife)'));
  expect([seen('Neon Bar'), seen('Club Nine'), seen('Night market')]).toEqual([0, 0, 2]); // before the answer
  await act(async () => { answered({ ok: true }); });
  expect(save).toHaveBeenCalledWith({ list_changes: { hidden_categories: { add: ['nightlife'] } } }, expect.anything());
  expect(seen('Neon Bar')).toBe(0);
});

it('Undo brings them back, here and on the server', async () => {
  await show();
  await menuOf(0);
  await fireEvent.press(screen.getByText('Hide this category (nightlife)'));
  await fireEvent.press(await screen.findByRole('button', { name: 'Undo. Hidden: nightlife' }));
  await waitFor(() => expect(seen('Neon Bar')).toBe(2));
  expect(save).toHaveBeenLastCalledWith({ list_changes: { hidden_categories: { remove: ['nightlife'] } } }, expect.anything());
  expect(screen.queryByTestId('hidden-choice-toast')).toBeNull();
});

it('a refused save brings the cards back and says so', async () => {
  save.mockResolvedValue({ ok: false });
  await show();
  await menuOf(0);
  await fireEvent.press(screen.getByText('Hide this category (nightlife)'));
  await screen.findByText('Could not hide nightlife. Try again.');
  expect([seen('Neon Bar'), seen('Club Nine')]).toEqual([2, 2]);
});

it('a card with several topics lets the person choose which one', async () => {
  await show();
  await menuOf(2);
  expect(screen.queryByText('Mute #streetfood')).toBeNull();
  await fireEvent.press(screen.getByText('Mute a topic…'));
  expect(screen.getByText('Mute #streetfood')).toBeTruthy();
  await fireEvent.press(screen.getByText('Mute #cheap_eats'));
  await waitFor(() => expect(seen('Night market')).toBe(0));
  expect(save).toHaveBeenCalledWith({ list_changes: { muted_hashtags: { add: ['cheap_eats'] } } }, expect.anything());
});

it('a card without a category or a topic has no such row', async () => {
  await show();
  await menuOf(3);
  expect(screen.getByText('Not interested')).toBeTruthy();
  expect(screen.queryByText(/Hide this category|Mute/)).toBeNull();
});

it('another account on this phone starts with nothing hidden', async () => {
  const view = await show();
  await menuOf(0);
  await fireEvent.press(screen.getByText('Hide this category (nightlife)'));
  await waitFor(() => expect(seen('Neon Bar')).toBe(0));
  setDiscoveryViewerFromSession('somebody-else');
  await view.rerender(<><List /><List /><HiddenChoiceToast /></>);
  expect(seen('Neon Bar')).toBe(2);
});

it('a video mutes its topic from its own menu', async () => {
  const onClose = jest.fn();
  await render(<MediaMoreMenu visible mediaId="v1" creatorId="c1" isOwner={false} hideable={{ topics: ['sunset'] }} onClose={onClose} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Mute #sunset' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith({ list_changes: { muted_hashtags: { add: ['sunset'] } } }, expect.anything()));
  expect(onClose).toHaveBeenCalled();
});
