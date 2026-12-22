/**
 * PostCard — the shared Pulse card no longer hides the buttons inside it.
 *
 * Reviewed checker at e4c0705cf: CompassFeedbackMenu's More options stayed
 * "potential" after the Compass repair because the shared PostCard (line 101)
 * was one accessible Pressable around it. Pulse's Question, Open Plan, Hidden
 * Gem and Itinerary cards put the menu there through actionsSlot.
 *
 * Checks, with the real CompassFeedbackMenu mounted in actionsSlot as Pulse does:
 *  - the text opens the post (screen-reader action and touch), named as the
 *    whole card was;
 *  - More options, the caller's own button and the engagement buttons are
 *    separate, named stops, each running only its own callback;
 *  - opening More options never opens the post.
 */
import React from 'react';
import { Pressable, Text } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { expectSeparateAction } from '../../../__fixtures__/accessibilityGroup.ts';
import { PostCard } from '../PostCard.tsx';
import { CompassFeedbackMenu } from '../../compass/CompassFeedbackMenu.tsx';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts';

// NOTE: The feedback menu's sends are observed, never made.
jest.mock('../../../services/ownedApiRequest.ts', () => ({ fetchOwnedApi: jest.fn() }));

const button = (name: string) => screen.getByRole('button', { name });

function card(overrides: Partial<React.ComponentProps<typeof PostCard>> = {}) {
  const calls = { open: jest.fn(), answer: jest.fn(), like: jest.fn(), comment: jest.fn(), save: jest.fn(), dismiss: jest.fn() };
  const view = (
    <PostCard
      id="synthetic-question-1"
      type="question"
      title="Best night walk in the old town?"
      city="Hoi An"
      onPress={calls.open}
      onLike={calls.like}
      onComment={calls.comment}
      onSave={calls.save}
      savedByMe
      actionsSlot={(
        <>
          <Pressable accessibilityRole="button" accessibilityLabel="Answer" onPress={calls.answer}><Text>Answer</Text></Pressable>
          <CompassFeedbackMenu recommendationId="synthetic-question-1" itemType="question" category="question" onDismiss={calls.dismiss} />
        </>
      )}
      {...overrides}
    />
  );
  return { calls, view };
}

beforeEach(() => jest.mocked(fetchOwnedApi).mockReset());

describe('PostCard — separate actions', () => {
  it('opens the post from its text, by the screen-reader action and by touch', async () => {
    const { calls, view } = card();
    await render(view);
    const open = button('Best night walk in the old town?');
    expectSeparateAction(open);
    await fireEvent(open, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    await fireEvent.press(screen.getByText('Best night walk in the old town?'));
    expect(calls.open).toHaveBeenCalledTimes(2);
    for (const other of ['answer', 'like', 'comment', 'save', 'dismiss'] as const) expect(calls[other]).not.toHaveBeenCalled();
  });

  it('can still be opened when it has no text at all', async () => {
    const { calls, view } = card({ title: null, caption: null, authorRow: <Text>synthetic author</Text> });
    await render(view);
    const open = screen.getByTestId('post-card-open');
    expect(open.props.accessibilityLabel).toBe('Open post');
    // Later siblings lie on top and take the touch.
    const drawn = JSON.stringify(screen.toJSON());
    expect(drawn.indexOf('synthetic author')).toBeGreaterThan(drawn.indexOf('"post-card-open"'));
    expectSeparateAction(open);
    await fireEvent(open, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(calls.open).toHaveBeenCalledTimes(1);
  });

  it('offers More options, the caller\'s button and the engagement buttons as their own named stops', async () => {
    const { calls, view } = card();
    await render(view);
    const more = button('More options');
    const named = [more, button('Answer'), button('Stamp'), button('Comment'), button('Saved')];
    for (const el of named) expectSeparateAction(el);
    expect(button('Saved').props.accessibilityState).toEqual(expect.objectContaining({ selected: true }));

    await fireEvent.press(button('Answer'));
    await fireEvent.press(button('Stamp'), { stopPropagation: jest.fn() });
    await fireEvent.press(button('Comment'), { stopPropagation: jest.fn() });
    await fireEvent.press(button('Saved'), { stopPropagation: jest.fn() });
    expect([calls.answer, calls.like, calls.comment, calls.save].map((f) => f.mock.calls.length)).toEqual([1, 1, 1, 1]);

    await fireEvent.press(more);
    expect(screen.getByText('Feedback')).toBeTruthy();
    expect(calls.open).not.toHaveBeenCalled();
    expect(fetchOwnedApi).not.toHaveBeenCalled();
  });

  it('names an untitled post as before', async () => {
    const { view } = card({ title: null, caption: null, captionNode: <Text>A rich caption</Text> });
    await render(view);
    expectSeparateAction(button('Post'));
  });
});
