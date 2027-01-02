/**
 * An answer to a meetup card in a chat that the server refuses, in a browser: it
 * was put back without a word, and an age refusal was shown on a phone only as "Error".
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

// NOTE: the real module imports the Supabase client; these two calls are all the card uses.
jest.mock('../../services/meetups.ts', () => ({ getMeetup: jest.fn(async () => ({ ok: false, data: null })), rsvpMeetup: jest.fn() }));
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../../context/SessionContext.tsx', () => ({ ...jest.requireActual('../../context/SessionContext.tsx'), useSession: () => ({ userId: 'me', isAuthed: true }) }));

import { router } from 'expo-router';
import { installWebAlert } from '../../lib/webAlert.ts';
import { rsvpMeetup } from '../../services/meetups.ts';
import { MeetupCard } from '../MeetupCardMessage.tsx';
import { WebAlertHost } from '../WebAlertHost.tsx';

let root: Root;
const container = document.body.appendChild(document.createElement('div'));
beforeEach(async () => {
  installWebAlert();
  root = createRoot(container);
  await act(async () => {
    root.render(<><WebAlertHost /><MeetupCard mine={false} payload={{ meetupId: 'm1', title: 'Dinner' } as never} /></>);
  });
});
afterEach(async () => { await act(async () => { root.unmount(); }); jest.clearAllMocks(); });

const question = () => document.querySelector<HTMLElement>('[data-testid="web-alert"]');
const click = (scope: ParentNode, text: string) => act(async () => {
  Array.from(scope.querySelectorAll<HTMLElement>('[role="button"]')).find((node) => (node.getAttribute('aria-label') ?? node.textContent) === text)!.click();
});

it('an ordinary refusal is told in the words of the server', async () => {
  jest.mocked(rsvpMeetup).mockResolvedValue({ ok: false, data: null, message: 'This meetup was cancelled' });
  await click(container, 'Going');
  expect(question()!.textContent).toBe('There was a problemThis meetup was cancelledOK');
  await click(question()!, 'OK');
});

it('an age refusal says what is missing and where to go for it', async () => {
  jest.mocked(rsvpMeetup).mockResolvedValue({ ok: false, data: null, message: 'x', reason: 'dob_missing' });
  await click(container, 'Going');
  expect(question()!.textContent).toContain('Date of birth required');
  await click(question()!, 'Go to profile');
  expect(router.push).toHaveBeenCalledWith('/profile/edit');
});
