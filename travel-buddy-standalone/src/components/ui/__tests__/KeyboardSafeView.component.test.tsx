/**
 * KeyboardSafeView / KeyboardSafeScrollView — verifies the canonical
 * keyboard-avoidance wrappers render the expected structure:
 *  - KeyboardAvoidingView with platform-correct behavior
 *  - offset prop forwarded to keyboardVerticalOffset
 *  - inner ScrollView (KeyboardSafeView only) with
 *    keyboardShouldPersistTaps="handled" and no scroll indicator
 *
 * Uses react-test-renderer directly so composite props (behavior,
 * keyboardVerticalOffset) are inspectable — RNTL v14 dropped the
 * UNSAFE_getByProps helpers.
 */
import React from 'react';
import { Keyboard, Text, Platform, ScrollView, StyleSheet } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import {
  KeyboardRoom, KeyboardSafeView,
  KeyboardSafeScrollView,
} from '../KeyboardSafeView.tsx';

const expectedBehavior = Platform.OS === 'ios' ? 'padding' : 'height';

function create(el: React.ReactElement) {
  let tr!: TestRenderer.ReactTestRenderer;
  act(() => {
    tr = TestRenderer.create(el);
  });
  return tr;
}

describe('KeyboardSafeView', () => {
  it('renders children inside a KeyboardAvoidingView + ScrollView', () => {
    const tr = create(
      <KeyboardSafeView offset={42}>
        <Text>hello</Text>
      </KeyboardSafeView>,
    );
    const kav = tr.root.findByType(KeyboardRoom);
    expect(kav.props.behavior).toBe(expectedBehavior);
    expect(kav.props.keyboardVerticalOffset).toBe(42);

    const scroll = tr.root.findByType(ScrollView);
    expect(scroll.props.keyboardShouldPersistTaps).toBe('handled');
    expect(scroll.props.showsVerticalScrollIndicator).toBe(false);

    expect(tr.root.findByType(Text).props.children).toBe('hello');
  });

  it('defaults offset to 0', () => {
    const tr = create(
      <KeyboardSafeView>
        <Text>x</Text>
      </KeyboardSafeView>,
    );
    expect(
      tr.root.findByType(KeyboardRoom).props.keyboardVerticalOffset,
    ).toBe(0);
  });
});

describe('KeyboardSafeScrollView', () => {
  it('renders a bare KeyboardAvoidingView (no inner ScrollView)', () => {
    const tr = create(
      <KeyboardSafeScrollView offset={7}>
        <Text>body</Text>
      </KeyboardSafeScrollView>,
    );
    const kav = tr.root.findByType(KeyboardRoom);
    expect(kav.props.behavior).toBe(expectedBehavior);
    expect(kav.props.keyboardVerticalOffset).toBe(7);
    expect(tr.root.findAllByType(ScrollView)).toHaveLength(0);
  });

  it('merges custom style over the flex:1 base', () => {
    const tr = create(
      <KeyboardSafeScrollView style={{ justifyContent: 'flex-end' }}>
        <Text>s</Text>
      </KeyboardSafeScrollView>,
    );
    const kav = tr.root.findByType(KeyboardRoom);
    const flat = Object.assign({}, ...[kav.props.style].flat(Infinity));
    expect(flat.flex).toBe(1);
    expect(flat.justifyContent).toBe('flex-end');
  });
});

describe('the place of the wrapper on the screen', () => {
  const sent: Record<string, (event: unknown) => void> = {};
  beforeEach(() => { jest.spyOn(Keyboard, 'addListener').mockImplementation((name, listener) => { sent[name] = listener as never; return { remove: jest.fn() } as never; }); });
  afterEach(() => { jest.restoreAllMocks(); });
  /** The room below the content once the keyboard is open: the wrapper begins `y` below its parent, and that one `above` below the top of the screen. */
  const room = async (above: number, y: number, height: number, screenY: number, offset = 0, hangsAtBottom = false) => {
    const tr = create(<KeyboardSafeScrollView offset={offset} hangsAtBottom={hangsAtBottom}><Text>body</Text></KeyboardSafeScrollView>);
    const wrapper = tr.root.findByType(KeyboardRoom);
    wrapper.instance.viewRef.current = { measure: (done: (...at: number[]) => void) => done(0, y, 400, height, 0, above + y) };
    const view = () => wrapper.children[0] as TestRenderer.ReactTestInstance;
    await act(async () => { view().props.onLayout({ persist() {}, nativeEvent: { layout: { x: 0, y, width: 400, height } } }); });
    await act(async () => { sent.keyboardWillShow({ duration: 0, easing: 'keyboard', endCoordinates: { screenX: 0, screenY, width: 400, height: 874 - screenY } }); });
    return StyleSheet.flatten(view().props.style as never as object as { paddingBottom: number }).paddingBottom;
  };

  it('ends at the keyboard, whatever lies above its parent', async () => {
    expect(await room(0, 0, 874, 546)).toBe(328);
    expect(await room(0, 110, 764, 546)).toBe(328);
    expect(await room(110, 0, 764, 546)).toBe(328); // a page below a header of its own
    expect(await room(133, 24, 717, 546)).toBe(328);
  });

  it('lifts a bar that hangs at the bottom by what the keyboard covers, on both phones', async () => {
    expect(await room(688, 60, 118, 546, 0, true)).toBe(320); // the overlay around it leaves 8 below
    jest.isolateModules(() => { // Android, with a copy of its own of everything
      jest.requireActual<typeof import('react-native')>('react-native').Platform.OS = 'android';
      const { createElement } = jest.requireActual<typeof import('react')>('react');
      const renderer = jest.requireActual<typeof import('react-test-renderer')>('react-test-renderer');
      const own = jest.requireActual<typeof import('../KeyboardSafeView.tsx')>('../KeyboardSafeView.tsx');
      const room = (props: object) => {
        let tree!: ReturnType<typeof renderer.create>;
        renderer.act(() => { tree = renderer.create(createElement(own.KeyboardSafeScrollView, { children: null, ...props })); });
        const drawn = tree.root.findByType(own.KeyboardRoom).props;
        renderer.act(() => { tree.unmount(); });
        return drawn;
      };
      const bar = room({ hangsAtBottom: true, style: { bottom: 0 } });
      expect(bar).toMatchObject({ behavior: 'padding', style: { bottom: 0 }, pointerEvents: 'box-none' });
      expect(StyleSheet.flatten(bar.style)).not.toHaveProperty('flex');
      expect(room({}).behavior).toBe('height');
    });
  });

  it('counts the page sheet on top of that, and leaves a keyboard without a place alone', async () => {
    expect(await room(50, 0, 762, 546, 62)).toBe(328);
    expect(await room(110, 0, 764, 0)).toBe(764);
    expect(await room(110, 0, 300, 546)).toBe(0);
  });
});
