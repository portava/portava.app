/**
 * PendingTagInbox — the "Ask me first" inbox (census-discovery §95, lane
 * W11-X3; §81.4 routed hunk R3; DV-76).
 *
 *   B1  each pending tag is listed by the tagger's @handle, with Approve and Decline
 *   B2  Approve calls the approve route and, once accepted, the tag leaves
 *   B3  Decline calls the self-removal and, once accepted, the tag leaves
 *   B4  a refused answer keeps the tag and shows the server's reason
 *   B5  nothing pending: an empty-state line, no buttons
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { PendingTagInbox } from '../PendingTagInbox.tsx';
import { approvePendingTag, declinePendingTag, type PendingTag } from '../../services/tagging.ts';

// NOTE: requireActual keeps pendingTagLine and the types real; only the two
// network calls are replaced.
jest.mock('../../services/tagging.ts', () => ({
  ...jest.requireActual('../../services/tagging.ts'),
  approvePendingTag: jest.fn(),
  declinePendingTag: jest.fn(),
}));

// NOTE: intentionally exhaustive — the real Supabase client pulls react-native
// native internals that crash under jest-expo (tagging.ts imports it).
jest.mock('../../lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: true }));

const approve = approvePendingTag as jest.Mock;
const decline = declinePendingTag as jest.Mock;
const TAGS: PendingTag[] = [
  { id: 't1', sourceType: 'post', sourceId: 's1', taggedAt: null, taggerId: 'u1', taggerHandle: 'ana' },
  { id: 't2', sourceType: 'comment', sourceId: 's2', taggedAt: null, taggerId: 'u2', taggerHandle: null },
];

beforeEach(() => {
  approve.mockReset(); decline.mockReset();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { (Alert.alert as jest.Mock).mockRestore(); });

describe('B — the inbox', () => {
  it('B1 lists each tag by @handle with its two answers', async () => {
    await render(<PendingTagInbox tags={TAGS} onAnswered={() => {}} />);
    expect(screen.getByText('@ana tagged you in a post')).toBeTruthy();
    expect(screen.getByText('Someone tagged you in a comment')).toBeTruthy();
    expect(screen.getByTestId('pending-tag-approve-t1')).toBeTruthy();
    expect(screen.getByTestId('pending-tag-decline-t2')).toBeTruthy();
  });

  it('B2 Approve: the approve call, then the tag leaves', async () => {
    approve.mockResolvedValue({ ok: true });
    const onAnswered = jest.fn();
    await render(<PendingTagInbox tags={TAGS} onAnswered={onAnswered} />);
    await fireEvent.press(screen.getByTestId('pending-tag-approve-t1'));
    await waitFor(() => expect(onAnswered).toHaveBeenCalledWith('t1'));
    expect(approve).toHaveBeenCalledWith('t1');
    expect(decline).not.toHaveBeenCalled();
  });

  it('B3 Decline: the self-removal, then the tag leaves', async () => {
    decline.mockResolvedValue({ ok: true });
    const onAnswered = jest.fn();
    await render(<PendingTagInbox tags={TAGS} onAnswered={onAnswered} />);
    await fireEvent.press(screen.getByTestId('pending-tag-decline-t2'));
    await waitFor(() => expect(onAnswered).toHaveBeenCalledWith('t2'));
    expect(decline).toHaveBeenCalledWith('t2');
    expect(approve).not.toHaveBeenCalled();
  });

  it('B4 a refused answer keeps the tag and says why', async () => {
    approve.mockResolvedValue({ ok: false, error: 'This tag was removed' });
    const onAnswered = jest.fn();
    await render(<PendingTagInbox tags={TAGS} onAnswered={onAnswered} />);
    await fireEvent.press(screen.getByTestId('pending-tag-approve-t1'));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Could not approve', 'This tag was removed'));
    expect(onAnswered).not.toHaveBeenCalled();
    expect(screen.getByTestId('pending-tag-approve-t1')).toBeTruthy();
  });

  it('B5 nothing pending: an empty-state line, no buttons', async () => {
    await render(<PendingTagInbox tags={[]} onAnswered={() => {}} />);
    expect(screen.getByTestId('pending-tag-inbox-empty')).toBeTruthy();
    expect(screen.queryByText('Approve')).toBeNull();
  });
});

describe('recipient review of existing hidden tags', () => {
  it('requests pages privately, retains a failed removal and removes only the chosen row after success', async () => {
    const tagging = jest.requireMock('../../services/tagging.ts');
    const load = jest.spyOn(tagging, 'fetchHiddenTags');
    const remove = jest.spyOn(tagging, 'removeSelfTag');
    load.mockResolvedValueOnce({ ok: true, data: { tags: [{ id: 'one', taggerHandle: 'ana', sourceType: 'post', taggedAt: null }], nextCursor: 'one' } });
    load.mockResolvedValueOnce({ ok: true, data: { tags: [{ id: 'two', taggerHandle: null, sourceType: 'comment', taggedAt: null }], nextCursor: null } });
    remove.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
    const { HiddenTagReview } = require('../HiddenTagReview.tsx');
    try {
      await render(<HiddenTagReview />);
      expect(load).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByText('Review hidden tags privately'));
      await waitFor(() => expect(screen.getByText('@ana · post')).toBeTruthy());
      await fireEvent.press(screen.getByText('Load more hidden tags'));
      await waitFor(() => expect(screen.getByText('comment')).toBeTruthy());
      expect(load).toHaveBeenLastCalledWith('one');
      await fireEvent.press(screen.getByLabelText('Remove tag on @ana · post'));
      await waitFor(() => expect(screen.getByText('Could not remove the tag. Try again.')).toBeTruthy());
      await fireEvent.press(screen.getByLabelText('Remove tag on @ana · post'));
      await waitFor(() => expect(screen.queryByText('@ana · post')).toBeNull());
      expect(remove).toHaveBeenLastCalledWith('one');
      expect(screen.getByText('comment')).toBeTruthy();
    } finally { load.mockRestore(); remove.mockRestore(); }
  });
});

describe('private Memory tag review', () => {
  it('loads only when requested, pages, and removes only after the signed self-removal returns removed', async () => {
    const tagging = jest.requireMock('../../services/tagging.ts');
    const read = jest.spyOn(tagging, 'fetchHiddenMemoryTags');
    const network = require('../../services/memorySocial.ts');
    const respond = jest.spyOn(network, 'respondToMemoryTag');
    const first = '11111111-1111-4111-8111-11111111aaaa';
    const second = '22222222-2222-4222-8222-22222222bbbb';
    read.mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true, data: { tags: [{ id: first, status: 'pending', taggedAt: null }], nextCursor: first } })
      .mockResolvedValueOnce({ ok: true, data: { tags: [{ id: second, status: 'approved', taggedAt: null }], nextCursor: null } });
    respond.mockResolvedValueOnce({ ok: false, kind: 'db_error' })
      .mockResolvedValueOnce({ ok: true, status: 'approved' }).mockResolvedValueOnce({ ok: true, status: 'removed' });
    const { HiddenTagReview } = require('../HiddenTagReview.tsx');
    try {
      const app = await render(<HiddenTagReview viewerId="current-person" />);
      expect(read).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByText('Review hidden Memory tags privately'));
      expect(screen.getByText('Could not load hidden Memory tags. Try again.')).toBeTruthy();
      await fireEvent.press(screen.getByText('Review hidden Memory tags privately'));
      await fireEvent.press(screen.getByText('Load more hidden Memory tags'));
      expect(read).toHaveBeenLastCalledWith(first);
      const firstLabel = 'Pending · Memory tag 1111aaaa';
      const secondLabel = 'Approved · Memory tag 2222bbbb';
      for (let i = 0; i < 2; i++) {
        await fireEvent.press(screen.getByLabelText(`Remove tag on ${firstLabel}`));
        expect(screen.getByText('Could not remove the tag. Try again.')).toBeTruthy();
        expect(screen.getByText(firstLabel)).toBeTruthy();
      }
      await fireEvent.press(screen.getByLabelText(`Remove tag on ${firstLabel}`));
      expect(respond).toHaveBeenLastCalledWith(first, 'current-person', 'remove', { expectedViewerId: 'current-person' });
      expect(screen.queryByText(firstLabel)).toBeNull();
      expect(screen.getByText(secondLabel)).toBeTruthy();
      await app.rerender(<HiddenTagReview viewerId="another-person" />);
      expect(screen.queryByText(secondLabel)).toBeNull();
      expect(screen.getByText('Review hidden Memory tags privately')).toBeTruthy();
      await app.rerender(<HiddenTagReview />);
      expect(screen.queryByText('Review hidden Memory tags privately')).toBeNull();
    } finally {
      read.mockRestore();
      respond.mockRestore();
    }
  });
});
