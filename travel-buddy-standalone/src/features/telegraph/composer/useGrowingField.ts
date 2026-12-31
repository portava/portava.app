import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Platform, type LayoutChangeEvent, type TextInputProps } from 'react-native';

/**
 * A message field that is one line high and grows with what is written, up to `most`, and gets lower again when words
 * are taken away. A phone does that by itself. A browser gives a field two lines and keeps them, so there it is told
 * its height. That is read from the field while it is one line high: at its own height it would never report less.
 */
export function useGrowingField(text: string, line: number, most: number): Pick<TextInputProps, 'numberOfLines' | 'onLayout'> & { style?: { height: number; flexBasis: number } } {
  const field = useRef<HTMLElement | null>(null);
  const [content, setContent] = useState(line);
  const measure = useCallback(() => {
    const node = field.current;
    if (!node) return;
    const { height, flexBasis } = node.style;
    node.style.height = node.style.flexBasis = `${line}px`;
    const words = node.scrollHeight;
    node.style.height = height; node.style.flexBasis = flexBasis;
    setContent(words);
  }, [line]);
  useLayoutEffect(measure, [measure, text]);
  // Also when its width changes: a turned phone, or the shortcuts beside it that go while something is written.
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    field.current = (event.nativeEvent as unknown as { target?: HTMLElement }).target ?? null;
    measure();
  }, [measure]);
  if (Platform.OS !== 'web') return {};
  const height = text.length === 0 ? line : Math.min(most, Math.max(line, content));
  return { numberOfLines: 1, onLayout, style: { height, flexBasis: height } }; // the field also stretches (flex: 1), and there the basis counts, not the height
}
