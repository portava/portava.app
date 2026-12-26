import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { ProfileCard } from '../cards/ProfileCard.tsx';
import { EventCard } from '../cards/EventCard.tsx';
import { CompassTelegraphTray } from '../CompassTelegraphTray.tsx';
import { ChangingNowCard } from '../../features/media/components/ChangingNowCard.tsx';

// NOTE: intentional stub — no account session or image network in this action test.
jest.mock('../../lib/supabase.ts', () => ({ supabase: null, isSupabaseConfigured: false }));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentional stub — render the event fallback without issuing a media request.
jest.mock('../../services/mediaUrl.ts', () => ({ useHydratedMedia: () => ({ resolved: {} }) }));
// NOTE: intentional stub — force a deterministic fallback thumbnail.
jest.mock('../../hooks/useEntityHeaderImage.ts', () => ({ useEntityHeaderImage: () => null }));
// NOTE: intentional stub — only the tray service response is synthetic.
jest.mock('../../services/compass.ts', () => ({
  fetchCompassTelegraphCards: async (threadId: string) => ({ ok: true, cards: [
    { id: 'place:00000000-0000-4000-8000-000000000001', title: 'Bar', type: 'place' },
    ...(threadId === 'thread' ? [{ id: '00000000-0000-4000-8000-000000000002', title: 'Park', type: 'event' }] : []),
  ] }),
}));

function action(name: string) {
  const button = screen.getByRole('button', { name });
  expectSeparateAction(button);
  return button;
}

it.each([true, false])('keeps profile navigation separate from following a private account (%s)', async isPrivate => {
  const open = jest.fn(), request = jest.fn(), follow = jest.fn();
  await render(<ProfileCard id="p" displayName="Alex" isPrivate={isPrivate} onPress={open} onFollow={follow} onRequest={request} />);
  await fireEvent.press(action(isPrivate ? 'Request to follow' : 'Follow'));
  expect(request).toHaveBeenCalledTimes(isPrivate ? 1 : 0);
  expect(follow).toHaveBeenCalledTimes(isPrivate ? 0 : 1);
  expect(open).not.toHaveBeenCalled();
  await fireEvent.press(action('Alex'));
  expect(open).toHaveBeenCalledTimes(1);
});

it('saves and joins an event without opening details', async () => {
  const open = jest.fn(), save = jest.fn(), join = jest.fn();
  await render(<EventCard id="event" title="Walk" state="open" startsAt={null} goingCount={1} onPress={open} onToggleSave={save} onRsvp={join} />);
  await fireEvent.press(action('Save event'));
  await fireEvent.press(action('RSVP to event'));
  expect(save).toHaveBeenCalledTimes(1);
  expect(join).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
  await fireEvent.press(action('Walk'));
  expect(open).toHaveBeenCalledTimes(1);
});

it('explains the changing zone without opening it', async () => {
  const open = jest.fn(), explain = jest.fn();
  const item = { id: 'zone', title: 'Market', freshness: 'recent' as const, whyThis: 'Nearby' };
  await render(<ChangingNowCard item={item} onPress={open} onWhyThis={explain} />);
  await fireEvent.press(action('Why am I seeing this?'));
  expect(explain).toHaveBeenCalledWith(item);
  expect(open).not.toHaveBeenCalled();
  await fireEvent.press(action('Market'));
  expect(open).toHaveBeenCalledWith(item);
});

it('previews a recommendation before exposing a separate share button', async () => {
  const share = jest.fn();
  await render(<CompassTelegraphTray visible threadId="thread" onDismiss={jest.fn()} onShareCard={share} />);
  await screen.findByLabelText('Preview Park');
  await fireEvent.press(action('Preview Park'));
  expect(share).not.toHaveBeenCalled();
  await fireEvent.press(action('Share to chat'));
  expect(share).toHaveBeenCalledWith(expect.objectContaining({ title: 'Park' }));
  expect(action('Shared')).toBeDisabled();
});

it('keeps a recommendation the chat cannot open as a preview, without a share button (D35-2)', async () => {
  const view = await render(<CompassTelegraphTray visible threadId="thread" onDismiss={jest.fn()} onShareCard={jest.fn()} />);
  await fireEvent.press(await screen.findByLabelText('Preview Bar'));
  expect(screen.queryByText('Share to chat')).toBeNull();
  expect(screen.getByText('Tap a card to preview, then share it to the chat.')).toBeTruthy();
  await view.unmount();
  await render(<CompassTelegraphTray visible threadId="places-only" onDismiss={jest.fn()} onShareCard={jest.fn()} />);
  await screen.findByLabelText('Preview Bar');
  expect(screen.getByText('Tap a card to preview it.')).toBeTruthy();
});

test('the small event card does not ask a host for an answer, and shows the whole time', async () => {
  const card = (hosting: boolean) => <EventCard id="event" title="Walk" state="open" startsAt="2099-08-01T18:00:00Z" timezone="Asia/Tokyo" goingCount={1} onPress={jest.fn()} onRsvp={jest.fn()} hosting={hosting} />;
  const view = await render(card(false));
  expect(view.getByRole('button', { name: 'RSVP to event' })).toBeTruthy();
  expect(view.getByText(/\(Tokyo time\)$/).props.numberOfLines).toBe(2);
  await view.rerender(card(true));
  expect(view.queryByRole('button', { name: 'RSVP to event' })).toBeNull();
  expect(view.getByText('You host this')).toBeTruthy();
});
