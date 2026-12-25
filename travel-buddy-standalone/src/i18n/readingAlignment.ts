/**
 * Lines text up on the side where reading starts, on an iPhone. Android and the app's boxes do that by themselves; an
 * iPhone puts text without a `textAlign` on the side of the PHONE's language, so with an English phone and the app in
 * Arabic every line of Arabic would sit at the left.
 *
 * React Native reads "left" on a Text as "where reading starts" (it swaps left and right in a right-to-left layout), so
 * that is the default given here. In a text field nothing is swapped: there "right" is the right.
 *
 * Imported for its effect, before any screen module (app/_layout.tsx). It changes nothing in a left-to-right language
 * (but see the end for Korean and Japanese), on Android, or in a browser (src/shims/react-native-web-Text.web.js does it there).
 */
import * as React from 'react';
import { Platform, type TextInputProps, type TextProps } from 'react-native';
import { appLocale, isRTL } from './core.ts';
import { textDirection } from './direction.ts';

type Module = {
  Text: React.ComponentType<TextProps>;
  TextInput: React.ComponentType<TextInputProps> & { State?: unknown };
  unstable_TextAncestorContext: React.Context<boolean>;
};

const START = { textAlign: 'left' } as const;
const FIELD_START = { textAlign: 'right' } as const;

export function alignToReadingStart(module: Module): void {
  const { Text, TextInput, unstable_TextAncestorContext: InsideText } = module;
  function AlignedText(props: TextProps) {
    // Only the outermost text has an alignment. On a piece inside it, it would undo a centred line.
    const inside = React.useContext(InsideText);
    const own = { ...START, writingDirection: textDirection(props.children) };
    return React.createElement(Text, inside ? props : { ...props, style: [own, props.style] });
  }
  AlignedText.displayName = 'Text';
  const AlignedTextInput = (props: TextInputProps) =>
    React.createElement(TextInput, { ...props, style: [FIELD_START, props.style] });
  AlignedTextInput.displayName = 'TextInput';
  AlignedTextInput.State = TextInput.State;
  Object.defineProperty(module, 'Text', { value: AlignedText, configurable: true, enumerable: true });
  Object.defineProperty(module, 'TextInput', { value: AlignedTextInput, configurable: true, enumerable: true });
}

if (Platform.OS === 'ios' && isRTL()) alignToReadingStart(require('react-native') as Module);

/**
 * Korean parts its words with spaces, yet React Native lets an iPhone end a line in the middle of one, unlike the labels
 * of the phone itself. Here every Text breaks its lines as those do. Japanese has no spaces; there the labels leave no single sign on the last line.
 */
export function breakBetweenWords(module: Pick<Module, 'Text'>, how: TextProps['lineBreakStrategyIOS'] = 'hangul-word'): void {
  const { Text } = module;
  const WordText = (props: TextProps) => React.createElement(Text, { lineBreakStrategyIOS: how, ...props });
  WordText.displayName = 'Text';
  Object.defineProperty(module, 'Text', { value: WordText, configurable: true, enumerable: true });
}
if (Platform.OS === 'ios' && (appLocale() === 'ko' || appLocale() === 'ja')) breakBetweenWords(require('react-native') as Module, appLocale() === 'ko' ? 'hangul-word' : 'standard');
