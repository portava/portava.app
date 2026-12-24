import React, { useState } from 'react';
import { Text } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';
import { setActiveLocale } from '../../../i18n/core.ts';
import { AmountInput } from '../AmountInput.tsx';

const changed = jest.fn();
/** A form that keeps its price as a number, as the add-on and package forms do. */
function Form({ price }: { price: number }) {
  const [amount, setAmount] = useState<number | null>(price);
  return (
    <>
      <AmountInput accessibilityLabel="Price" value={amount} onChange={(value) => { changed(value); setAmount(value); }} />
      <Text onPress={() => setAmount(20)}>Take 20</Text>
    </>
  );
}
/** Types one key after the other into what the field shows, as a keyboard does. */
async function type(screen: Awaited<ReturnType<typeof render>>, keys: string) {
  for (const key of keys) {
    const field = screen.getByLabelText('Price');
    await fireEvent.changeText(field, field.props.value + key);
  }
  return screen.getByLabelText('Price').props.value;
}
beforeEach(() => changed.mockClear());
afterEach(() => setActiveLocale('en', null));

it.each([['en-US', '12.50', 12.5], ['vi-VN', '12,50', 12.5], ['vi-VN', '150.000', 150000], ['en-US', '150.000', 150000], ['ar-EG', '١٢٫٥', 12.5]])('on a phone in %s, %s typed key by key is %d', async (phone, keys, amount) => {
  setActiveLocale('en', null, phone);
  const screen = await render(<Form price={0} />);
  expect(screen.getByLabelText('Price').props.value).toBe('');
  expect(await type(screen, keys)).toBe(keys);
  expect(changed).toHaveBeenLastCalledWith(amount);
});

it('starts with the stored amount in the notation of the phone, shows one that the form sets later, and takes no letters', async () => {
  setActiveLocale('en', null, 'vi-VN');
  const screen = await render(<Form price={12.5} />);
  expect(screen.getByLabelText('Price').props.value).toBe('12,5');
  expect(await type(screen, '5')).toBe('12,55');
  await fireEvent.press(screen.getByText('Take 20'));
  expect(screen.getByLabelText('Price').props.value).toBe('20');
  expect(await type(screen, 'abc')).toBe('20');
});

it.each(['', '12..', '12,,5', '1.234.5', '12.345,678'])('keeps "%s" in the field, and tells the form that it is no amount: not 0', async (typed) => {
  const screen = await render(<Form price={20} />);
  await fireEvent.changeText(screen.getByLabelText('Price'), typed);
  expect(changed).toHaveBeenLastCalledWith(null);
  expect(screen.getByLabelText('Price').props.value).toBe(typed);
});
