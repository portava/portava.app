import React from 'react';
import { Alert, Text, TextInput } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Modal, DraftInput, DraftDismiss } from '../Modal.tsx';
import { COVER_GONE_MS, closeCovers } from '../../../lib/covers.ts';

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });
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

describe('while somebody types in it', () => {
  const open = async (keepsText = false) => {
    jest.spyOn(TextInput.State, 'currentlyFocusedInput').mockReturnValue({} as never);
    const question = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const back = jest.fn();
    await render(<Modal keepsText={keepsText} visible onRequestClose={back}><TextInput /></Modal>);
    let done = false;
    await act(async () => { void closeCovers()!.then(() => { done = true; }); });
    const answer = async (text: string) => {
      await act(async () => { question.mock.calls[0]![2]!.find((button) => button.text === text)!.onPress!(); });
      await act(async () => { await jest.advanceTimersByTimeAsync(COVER_GONE_MS); });
    };
    return { question, back, answer, done: () => done };
  };

  it('asks first, and stays with "Keep writing"', async () => {
    const { question, back, answer, done } = await open();
    expect(question).toHaveBeenCalledTimes(1);
    expect(done()).toBe(false);
    await answer('Keep writing');
    expect(back).not.toHaveBeenCalled();
    expect(done()).toBe(true);
  });

  it('goes with "Stop"', async () => {
    const { back, answer, done } = await open();
    await answer('Stop');
    expect(back).toHaveBeenCalledTimes(1);
    expect(done()).toBe(true);
  });

  it('does not ask for a sheet that keeps the text or asks itself', async () => {
    const { question, back } = await open(true);
    expect(question).not.toHaveBeenCalled();
    expect(back).toHaveBeenCalledTimes(1);
  });
});

describe('a draft after the keyboard has closed', () => {
  it('keeps edits on Back, prevents duplicate prompts, then allows explicit discard', async () => {
    const question = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const back = jest.fn();
    function Form() {
      const [text, setText] = React.useState('already here');
      return <Modal visible onRequestClose={back}>
        <DraftInput testID="draft" value={text} onChangeText={setText} />
        <DraftDismiss testID="outside" onPress={back} />
      </Modal>;
    }
    await render(<Form />);
    await fireEvent.changeText(screen.getByTestId('draft'), 'my changes');
    await fireEvent(screen.getByTestId('draft'), 'requestClose', {});
    await fireEvent.press(screen.getByTestId('outside'));
    expect(question).toHaveBeenCalledTimes(1);
    await act(async () => { question.mock.calls[0]![2]![0]!.onPress!(); });
    expect(back).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('outside'));
    await act(async () => { question.mock.calls[1]![2]![1]!.onPress!(); });
    expect(back).toHaveBeenCalledTimes(1);
  });
  it('lets Back work when the edit is undone', async () => {
    const back = jest.fn();
    await render(<Modal visible onRequestClose={back}><DraftInput testID="draft" value="initial" /></Modal>);
    await fireEvent.changeText(screen.getByTestId('draft'), 'new');
    await fireEvent.changeText(screen.getByTestId('draft'), 'initial');
    await fireEvent(screen.getByTestId('draft'), 'requestClose', {});
    expect(back).toHaveBeenCalledTimes(1);
  });
});
