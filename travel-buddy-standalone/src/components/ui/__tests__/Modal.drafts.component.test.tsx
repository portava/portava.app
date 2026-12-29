/**
 * When a sheet asks before it drops what somebody typed, and when it must not.
 * The question belongs to one opening of one sheet, for one target and one login.
 */
import React from 'react';
import { Alert, Text, TextInput } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Modal, DraftChoices, DraftInput, DraftDismiss } from '../Modal.tsx';
import { COVER_GONE_MS, closeCovers } from '../../../lib/covers.ts';

let mockLogin = { current: true };
// NOTE: intentionally exhaustive — the real module reads the signed-in store.
jest.mock('../../../services/observedOwnerSnapshot.ts', () => ({
  captureObservedOwnerSnapshot: () => { const login = mockLogin; return { isCurrent: () => login.current }; },
}));

let question: jest.SpyInstance;
beforeEach(() => { mockLogin = { current: true }; question = jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });
const answer = async (text: 'Keep writing' | 'Stop', call = question.mock.calls.length - 1) => {
  await act(async () => { question.mock.calls[call]![2]!.find((b: { text: string }) => b.text === text)!.onPress!(); });
};
const back = async (id = 'draft') => { await fireEvent(screen.getByTestId(id), 'requestClose', {}); };

type Props = { close: () => void; target?: string; visible?: boolean; dirty?: (text: string) => boolean };
/** Two steps with the text kept above them, a result, a reset by the sheet itself, and a close icon with its own callback. */
function Sheet({ close, target, visible = true, dirty }: Props) {
  const [text, setText] = React.useState('');
  const [step, setStep] = React.useState<'pick' | 'write' | 'done'>('write');
  return <Modal visible={visible} draftFor={target} dirty={dirty && step !== 'done' ? dirty(text) : dirty ? false : undefined} onRequestClose={close}>
    <Text testID="sheet">{step}</Text>
    {step === 'write' ? <DraftInput testID="draft" value={text} onChangeText={setText} /> : null}
    <Text onPress={() => setStep('pick')}>back a step</Text>
    <Text onPress={() => setStep('write')}>on a step</Text>
    <Text onPress={() => setStep('done')}>saved</Text>
    <Text onPress={() => setText('')}>added, next one</Text>
    <DraftDismiss testID="x" onPress={() => { close(); }} />
  </Modal>;
}

it('does not ask after a save that shows its result in the same sheet', async () => {
  const close = jest.fn();
  await render(<Sheet close={close} />);
  await fireEvent.changeText(screen.getByTestId('draft'), 'a report');
  await fireEvent.press(screen.getByText('saved'));
  await fireEvent.press(screen.getByTestId('x'));
  expect(question).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});

it('does not ask once the sheet itself emptied the field after a save', async () => {
  const close = jest.fn();
  await render(<Sheet close={close} />);
  await fireEvent.changeText(screen.getByTestId('draft'), 'first');
  await fireEvent.press(screen.getByText('added, next one'));
  await back();
  expect(question).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
  await fireEvent.changeText(screen.getByTestId('draft'), 'second');
  await back();
  expect(question).toHaveBeenCalledTimes(1);
});

it('does not take values that arrive later for something typed', async () => {
  const close = jest.fn();
  const view = await render(<Modal visible onRequestClose={close}><DraftInput testID="draft" value="" /></Modal>);
  await view.rerender(<Modal visible onRequestClose={close}><DraftInput testID="draft" value="loaded" /></Modal>);
  await back();
  expect(question).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});

it('does not ask for a key the field refused', async () => {
  const close = jest.fn();
  await render(<Modal visible onRequestClose={close}><DraftInput testID="draft" value="12" onChangeText={() => {}} /></Modal>);
  await fireEvent.changeText(screen.getByTestId('draft'), '12x');
  await back();
  expect(question).not.toHaveBeenCalled();
});

it('still asks for text the field stores in another shape', async () => {
  const close = jest.fn();
  const Upper = () => { const [v, set] = React.useState(''); return <DraftInput testID="draft" value={v} onChangeText={(n) => set(n.toUpperCase())} />; };
  await render(<Modal visible onRequestClose={close}><Upper /></Modal>);
  await fireEvent.changeText(screen.getByTestId('draft'), 'ab');
  await back();
  expect(question).toHaveBeenCalledTimes(1);
});

describe('a sheet of several steps that keeps its text says so', () => {
  const dirty = (text: string) => text !== '';
  it('asks from the step that does not show the field, and keeps the exact text', async () => {
    const close = jest.fn();
    await render(<Sheet close={close} dirty={dirty} />);
    await fireEvent.changeText(screen.getByTestId('draft'), '  two\nlines ');
    await fireEvent.press(screen.getByText('back a step'));
    await back('sheet');
    expect(question).toHaveBeenCalledTimes(1);
    await answer('Keep writing');
    expect(close).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('on a step'));
    expect(screen.getByTestId('draft').props.value).toBe('  two\nlines ');
  });
  it('does not ask when the text is removed again after the field came back, nor after the save', async () => {
    const close = jest.fn();
    await render(<Sheet close={close} dirty={dirty} />);
    await fireEvent.changeText(screen.getByTestId('draft'), 'x');
    await fireEvent.press(screen.getByText('back a step'));
    await fireEvent.press(screen.getByText('on a step'));
    await fireEvent.changeText(screen.getByTestId('draft'), '');
    await back();
    expect(question).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByTestId('draft'), 'x');
    await fireEvent.press(screen.getByText('saved'));
    await fireEvent.press(screen.getByTestId('x'));
    expect(question).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(2);
  });
});

describe('a field that is built anew while the sheet is open', () => {
  function Rebuilt({ close, visible = true, first = '' }: { close: () => void; visible?: boolean; first?: string }) {
    const [text, setText] = React.useState(first);
    const [build, setBuild] = React.useState(0);
    return <Modal visible={visible} onRequestClose={close}>
      <DraftInput key={build} testID="draft" value={text} onChangeText={setText} />
      <Text onPress={() => setBuild(build + 1)}>again</Text>
      <Text onPress={() => { setText('from the server'); setBuild(build + 1); }}>another text</Text>
    </Modal>;
  }
  it('still asks, and knows the text it started from', async () => {
    const close = jest.fn();
    await render(<Rebuilt close={close} first="as saved" />);
    await fireEvent.changeText(screen.getByTestId('draft'), 'edited');
    await fireEvent.press(screen.getByText('again'));
    await fireEvent.press(screen.getByText('again'));
    await back();
    expect(question).toHaveBeenCalledTimes(1);
    await answer('Keep writing');
    expect(screen.getByTestId('draft').props.value).toBe('edited');
    await fireEvent.changeText(screen.getByTestId('draft'), 'as saved');
    await back();
    expect(question).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });
  it('does not ask when it comes back with another text, or in the next opening', async () => {
    const close = jest.fn();
    const view = await render(<Rebuilt close={close} />);
    await fireEvent.changeText(screen.getByTestId('draft'), 'edited');
    await fireEvent.press(screen.getByText('another text'));
    await back();
    expect(close).toHaveBeenCalledTimes(1);
    await fireEvent.changeText(screen.getByTestId('draft'), 'edited');
    await view.rerender(<Rebuilt close={close} visible={false} />);
    await view.rerender(<Rebuilt close={close} />);
    await back();
    expect(question).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(2);
  });
});

describe('an answer that comes late', () => {
  const ask = async (props: Props) => {
    const view = await render(<Sheet {...props} />);
    await fireEvent.changeText(screen.getByTestId('draft'), 'about A');
    await fireEvent.press(screen.getByTestId('x'));
    expect(question).toHaveBeenCalledTimes(1);
    return view;
  };
  it('closes nothing after another login', async () => {
    const close = jest.fn();
    await ask({ close });
    mockLogin.current = false;
    await answer('Stop');
    expect(close).not.toHaveBeenCalled();
  });
  it('closes nothing when the sheet is about something else by then', async () => {
    const close = jest.fn();
    const view = await ask({ close, target: 'A' });
    await view.rerender(<Sheet close={close} target="B" />);
    await answer('Stop');
    expect(close).not.toHaveBeenCalled();
  });
  it('closes nothing when the sheet was hidden and opened again', async () => {
    const close = jest.fn();
    const view = await ask({ close });
    await view.rerender(<Sheet close={close} visible={false} />);
    await view.rerender(<Sheet close={close} />);
    await answer('Stop');
    expect(close).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('x')); // the new opening is not left waiting for the old question
    expect(close).toHaveBeenCalledTimes(1);
  });
  it('uses the callback of the last render', async () => {
    const first = jest.fn(); const last = jest.fn();
    const view = await ask({ close: first });
    await view.rerender(<Sheet close={last} />);
    await answer('Stop');
    expect(first).not.toHaveBeenCalled();
    expect(last).toHaveBeenCalledTimes(1);
  });
});

it('asks for the nested sheet alone, and leaves the one below with its text', async () => {
  const outer = jest.fn(); const inner = jest.fn();
  await render(<Modal visible onRequestClose={outer}>
    <DraftInput testID="outer" defaultValue="" />
    <Modal visible onRequestClose={inner}><DraftInput testID="inner" defaultValue="" /></Modal>
  </Modal>);
  await fireEvent.changeText(screen.getByTestId('inner'), 'inner text');
  await back('inner');
  expect(question).toHaveBeenCalledTimes(1);
  await answer('Stop');
  expect(inner).toHaveBeenCalledTimes(1);
  expect(outer).not.toHaveBeenCalled();
});

describe('a link that opens a page', () => {
  const link = async () => { jest.useFakeTimers(); await act(async () => { void closeCovers(); }); await act(async () => { await jest.advanceTimersByTimeAsync(COVER_GONE_MS); }); };
  it('does not ask for a field that has the focus and was not changed', async () => {
    jest.spyOn(TextInput.State, 'currentlyFocusedInput').mockReturnValue({} as never);
    const close = jest.fn();
    await render(<Modal visible onRequestClose={close}><DraftInput testID="draft" value="as it was" /></Modal>);
    await fireEvent(screen.getByTestId('draft'), 'focus');
    await link();
    expect(question).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });
  it('asks for a changed one', async () => {
    const close = jest.fn();
    await render(<Modal visible onRequestClose={close}><DraftInput testID="draft" defaultValue="" /></Modal>);
    await fireEvent.changeText(screen.getByTestId('draft'), 'new');
    await link();
    expect(question).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });
});

describe('what was chosen and not typed', () => {
  /** A date that the sheet reads from the server after it opened, a text field, and a photo. */
  function Choices({ close, saved, visible = true, saving = false }: { close: () => void; saved?: string; visible?: boolean; saving?: boolean }) {
    const [day, setDay] = React.useState(saved ?? 'monday');
    const [text, setText] = React.useState('');
    return <Modal visible={visible} dirty={saving ? false : undefined} onRequestClose={close}>
      <DraftChoices now={[day, new Date(0)]} saved={saved === undefined ? undefined : [saved, new Date(0)]} />
      <DraftInput testID="draft" value={text} onChangeText={setText} />
      <Text onPress={() => setDay('friday')}>friday</Text>
      <Text onPress={() => setDay('monday')}>monday</Text>
      <DraftDismiss testID="x" onPress={close} />
    </Modal>;
  }

  it('asks for a choice in its own words, and not once it was taken back', async () => {
    const close = jest.fn();
    await render(<Choices close={close} />);
    await fireEvent.press(screen.getByText('friday'));
    await back();
    expect(question.mock.calls[0]!.slice(0, 2)).toEqual(['Discard your changes?', 'What you changed here is not saved.']);
    expect(question.mock.calls[0]![2].map((b: { text: string }) => b.text)).toEqual(['Keep editing', 'Discard']);
    expect(close).not.toHaveBeenCalled();
    await act(async () => { question.mock.calls[0]![2][0].onPress(); });
    await fireEvent.press(screen.getByText('monday'));
    await fireEvent.press(screen.getByTestId('x'));
    expect(question).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('speaks of the typing when there is some as well', async () => {
    await render(<Choices close={jest.fn()} />);
    await fireEvent.press(screen.getByText('friday'));
    await fireEvent.changeText(screen.getByTestId('draft'), 'and a note');
    await back();
    expect(question.mock.calls.map(([title]) => title)).toEqual(['Stop writing?']);
  });

  it('does not ask while the choice is being saved', async () => {
    const close = jest.fn();
    const view = await render(<Choices close={close} />);
    await fireEvent.press(screen.getByText('friday'));
    await view.rerender(<Choices close={close} saving />);
    await back();
    expect(question).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('starts from what the sheet shows each time it opens', async () => {
    const close = jest.fn();
    const view = await render(<Choices close={close} />);
    await fireEvent.press(screen.getByText('friday'));
    await view.rerender(<Choices close={close} visible={false} />);
    await view.rerender(<Choices close={close} />);
    await back();
    expect(question).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('compares with what is stored when the sheet names it', async () => {
    const close = jest.fn();
    await render(<Choices close={close} saved="friday" />);
    await fireEvent.press(screen.getByText('monday'));
    await back();
    expect(question).toHaveBeenCalledTimes(1);
  });
});

describe('a question that the phone lost', () => {
  /** Android can build its window anew, or show another notice in place of this one: then nobody can answer any more. */
  const lose = () => { jest.setSystemTime(Date.now() + 5000); };
  const typed = async (close: () => void) => {
    jest.useFakeTimers();
    await render(<Sheet close={close} />);
    await fireEvent.changeText(screen.getByTestId('draft'), 'x');
  };

  it('is asked again when the sheet is pressed later, and only the new answer counts', async () => {
    const close = jest.fn();
    await typed(close);
    await back();
    await fireEvent.press(screen.getByTestId('x'));
    await back();
    expect(question).toHaveBeenCalledTimes(1); // a double tap is one question
    lose();
    await fireEvent.press(screen.getByTestId('x'));
    expect(question).toHaveBeenCalledTimes(2);
    await answer('Stop', 0);
    expect(close).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByTestId('x'));
    expect(question).toHaveBeenCalledTimes(2); // the late answer to the first did not end the second
    await answer('Stop');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('is not put a second time by a link that arrives meanwhile', async () => {
    const close = jest.fn();
    await typed(close);
    await back();
    lose();
    const gone = closeCovers();
    await act(async () => { await jest.advanceTimersByTimeAsync(COVER_GONE_MS); });
    await gone;
    expect(question).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });
});
