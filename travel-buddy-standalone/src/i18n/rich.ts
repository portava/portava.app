import { Fragment, createElement, type ReactNode } from 'react';
import { PLACEHOLDER, messageTemplate, type MessageKey, type MessageParam } from './core.ts';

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
  return messageTemplate(key, values.count).split(PLACEHOLDER).map((part, i) =>
    i % 2 === 0 ? part : createElement(Fragment, { key: i }, part in values ? values[part] : `{${part}}`));
}
