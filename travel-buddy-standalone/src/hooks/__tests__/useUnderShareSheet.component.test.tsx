/** What stays as it is while the phone's share sheet lies above, and what does not. */
import React from 'react';
import { Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
// NOTE: intentionally exhaustive — the real observer, with a login of the test.
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
import { noteShareSheet, useKeepsViewerBelow, useUnderShareSheet } from '../useUnderShareSheet.ts';
import { noteDiscoveryViewer, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

const ME = '10000000-0000-4000-a000-000000000001', OTHER = '30000000-0000-4000-a000-000000000003';
const drawn: string[] = [];
function Page({ of }: { of: string }) {
  const shown = useUnderShareSheet(of);
  drawn.push(shown);
  return <Text>{shown}</Text>;
}
const sheet = (open: boolean) => act(async () => { noteShareSheet(open); });
const sees = () => screen.getByText(/./).props.children;

beforeEach(() => { setDiscoveryViewerFromSession(ME); seedObservedOwnerSession(ME, 'phone'); });
afterEach(() => { noteShareSheet(false); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });

it('the last answer from before the share sheet stays until that has closed', async () => {
  const view = await render(<Page of="one" />);
  await view.rerender(<Page of="two" />);
  await sheet(true);
  await view.rerender(<Page of="three" />);
  expect(sees()).toBe('two');
  // A login that cannot be renewed for a moment is still the same account.
  await act(async () => { noteDiscoveryViewer('anon'); });
  await view.rerender(<Page of="four" />);
  expect(sees()).toBe('two');
  await sheet(false);
  expect(sees()).toBe('four');
});

it('nothing of the earlier account is drawn once more when somebody else has signed in', async () => {
  const view = await render(<Page of="for me" />);
  await sheet(true);
  await act(async () => { setDiscoveryViewerFromSession(OTHER); seedObservedOwnerSession(OTHER, 'phone'); });
  drawn.length = 0;
  await view.rerender(<Page of="for somebody else" />);
  expect([sees(), drawn.includes('for me')]).toEqual(['for somebody else', false]);
});

describe('a sheet of our own that somebody writes in', () => {
  function Writes({ open }: { open: boolean }) { useKeepsViewerBelow(open); return null; }
  const both = (of: string, sheet: React.ReactElement | null) => <><Page of={of} />{sheet}</>;

  it.each([['is closed', <Writes key="sheet" open={false} />], ['goes with what it lies in', null]])('keeps what lies below until it %s', async (_how, gone) => {
    const view = await render(both('one', <Writes key="sheet" open={false} />));
    await view.rerender(both('two', <Writes key="sheet" open={false} />));
    expect(sees()).toBe('two');
    await view.rerender(both('two', <Writes key="sheet" open />));
    await view.rerender(both('three', <Writes key="sheet" open />));
    expect(sees()).toBe('two');
    await view.rerender(both('three', gone));
    expect(sees()).toBe('three');
  });
});
