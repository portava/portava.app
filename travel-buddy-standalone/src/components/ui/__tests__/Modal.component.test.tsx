import React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Modal } from '../Modal.tsx';
import { COVER_GONE_MS, closeCovers } from '../../../lib/covers.ts';

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });
const openPage = async () => {
  let answer: Promise<void> | null = null;
  await act(async () => { answer = closeCovers(); });
  expect(answer).not.toBeNull();
  for (let sheet = 0; sheet < 3; sheet += 1) await act(async () => { await jest.advanceTimersByTimeAsync(COVER_GONE_MS); });
  await answer;
};

/** A page with a sheet, and a second sheet that the first one opened. */
function Page({ asks = false, log }: { asks?: boolean; log: string[] }) {
  const [outer, setOuter] = React.useState(true);
  const [inner, setInner] = React.useState(false);
  return <>
    <Text>the page</Text>
    <Modal visible={outer} onRequestClose={() => { log.push('outer'); setOuter(false); }}>
      <Text onPress={() => setInner(true)}>outer sheet</Text>
      <Modal visible={inner} onRequestClose={() => { log.push('inner'); if (!asks) setInner(false); }}><Text>inner sheet</Text></Modal>
    </Modal>
  </>;
}

it('goes the way Back closes it when a link or a notification opens a page, one after the other', async () => {
  const log: string[] = [];
  await render(<Page log={log} />);
  await fireEvent.press(screen.getByText('outer sheet'));
  expect(screen.getByText('inner sheet')).toBeTruthy();
  await openPage();
  expect(log).toEqual(['inner', 'outer']);
  expect(screen.queryByText('outer sheet')).toBeNull();
  expect(screen.getByText('the page')).toBeTruthy();
  expect(closeCovers()).toBeNull();
});

it('uses the close action of the last render, and a hidden or unmounted sheet is not asked', async () => {
  const first = jest.fn(); const latest = jest.fn();
  const view = await render(<Modal visible onRequestClose={first}><Text>x</Text></Modal>);
  await view.rerender(<Modal visible onRequestClose={latest}><Text>x</Text></Modal>);
  await openPage();
  expect(first).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledTimes(1);
  await view.rerender(<Modal visible={false} onRequestClose={latest}><Text>x</Text></Modal>);
  expect(closeCovers()).toBeNull();
  await view.rerender(<Modal visible onRequestClose={latest}><Text>x</Text></Modal>);
  await view.unmount();
  expect(closeCovers()).toBeNull();
});

it('a sheet that cannot be closed stays, and the page opens all the same', async () => {
  await render(<Modal visible><Text>must be answered</Text></Modal>);
  await openPage();
  expect(screen.getByText('must be answered')).toBeTruthy();
});

it('an inner sheet that asks something first keeps itself and the one below it', async () => {
  const log: string[] = [];
  await render(<Page asks log={log} />);
  await fireEvent.press(screen.getByText('outer sheet'));
  await openPage();
  expect(log).toEqual(['inner']);
  expect(screen.getByText('inner sheet')).toBeTruthy();
});
