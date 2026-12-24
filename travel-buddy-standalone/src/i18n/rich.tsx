import React from 'react';
import { PLACEHOLDER, messageTemplate, type MessageKey, type MessageParam } from './core.ts';

/**
 * tr() for a sentence with elements inside it, so a translation can move them:
 *   <Text>{trx('auth.agree', { terms: <Text onPress={open}>{tr('auth.terms')}</Text> })}</Text>
 */
export function trx<K extends MessageKey>(
  key: K,
  params: { [P in MessageParam<K>]: P extends 'count' ? number : React.ReactNode },
): React.ReactNode {
  const values = params as Record<string, React.ReactNode>;
  // split() with one capture group: text at even places, placeholder names at odd ones.
  return messageTemplate(key, values.count).split(PLACEHOLDER).map((part, i) =>
    i % 2 === 0 ? part : <React.Fragment key={i}>{part in values ? values[part] : `{${part}}`}</React.Fragment>);
}
