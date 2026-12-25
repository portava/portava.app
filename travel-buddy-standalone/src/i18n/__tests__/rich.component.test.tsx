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

it('closes a Chinese sentence up around a Chinese name, also when the name is an element', async () => {
  setActiveLocale('zh', { test: { invited: '{name} 邀请了你' } });
  const line = (name: string) => <Text testID="line">{say('test.invited', { name: <Text>{name}</Text> })}</Text>;
  const view = await render(line('小明'));
  expect(screen.getByTestId('line')).toHaveTextContent('小明邀请了你');
  await view.rerender(line('Ana'));
  expect(screen.getByTestId('line')).toHaveTextContent('Ana 邀请了你');
});
