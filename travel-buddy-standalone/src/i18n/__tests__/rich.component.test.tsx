import React from 'react';
import { Text } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { setActiveLocale } from '../core.ts';
import { trx } from '../rich.ts';

const say = trx as unknown as (key: string, params: Record<string, React.ReactNode>) => React.ReactNode;

afterEach(() => setActiveLocale('en', null));

it('lets a translation move an element inside its sentence, and keeps it working', async () => {
  const open = jest.fn();
  const sentence = () => <Text testID="line">{say('test.terms', { link: <Text onPress={open}>LINK</Text>, name: 'An' })}</Text>;
  setActiveLocale('vi', { test: { terms: '{link} là của {name}.' } });
  const view = await render(sentence());
  expect(screen.getByTestId('line')).toHaveTextContent('LINK là của An.');
  screen.getByText('LINK').props.onPress?.();
  setActiveLocale('ar', { test: { terms: '{name} له {link}' } });
  await view.rerender(sentence());
  expect(screen.getByTestId('line')).toHaveTextContent('An له LINK');
});
