import { Fragment, createElement, isValidElement, type ReactNode } from 'react';
import { PLACEHOLDER, closedUp, messageTemplate, type MessageKey, type MessageParam } from './core.ts';

/**
 * tr() for a sentence with elements inside it, so a translation can move them:
 *   <Text>{trx('auth.agree', { terms: <Text onPress={open}>{tr('auth.terms')}</Text> })}</Text>
 *
 * No JSX here: services load this folder too, also where only plain TypeScript runs.
 */
export function trx<K extends MessageKey>(
  key: K,
  params: { [P in MessageParam<K>]: P extends 'count' ? number : ReactNode },
): ReactNode {
  const values = params as Record<string, ReactNode>;
  // split() with one capture group: text at even places, placeholder names at odd ones.
  return closedUp(messageTemplate(key, values.count), Object.fromEntries(Object.entries(values).map(([name, value]) => [name, wordsOf(value)]))).split(PLACEHOLDER).map((part, i) =>
    i % 2 === 0 ? part : createElement(Fragment, { key: i }, part in values ? values[part] : `{${part}}`));
}

/** The text in a value, as far as it is written right there: "小明" of `<Text style={bold}>小明</Text>`. */
const wordsOf = (value: ReactNode): unknown => (isValidElement<{ children?: ReactNode }>(value) ? wordsOf(value.props.children) : value);
