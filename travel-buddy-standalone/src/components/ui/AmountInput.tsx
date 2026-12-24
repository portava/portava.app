import React, { useState } from 'react';
import { TextInput, type TextInputProps } from 'react-native';
import { asTyped, parseTypedNumber } from '../../i18n/index.ts';

type Props = Omit<TextInputProps, 'value' | 'defaultValue' | 'onChange' | 'onChangeText'> & {
  value: number;
  onChange: (value: number) => void;
  /** What stands in the field for an amount of 0. */
  zero?: string;
};

const amountOf = (typed: string): number => parseTypedNumber(typed) ?? 0;

/**
 * A field for an amount that its form keeps as a number. The field itself keeps what was typed: "12," is on the way to
 * "12,5" but means 12, and a field that shows the number again takes the comma away, so that 12,5 becomes 125.
 */
export function AmountInput({ value, onChange, zero = '', ...input }: Props) {
  const [typed, setTyped] = useState('');
  const shown = typed !== '' && amountOf(typed) === value ? typed : value === 0 ? zero : asTyped(value);
  return (
    <TextInput
      {...input}
      value={shown}
      onChangeText={(text) => {
        const kept = text.replace(/[^\d\u0660-\u0669\u06f0-\u06f9.,\u066b\u066c]/g, '');
        setTyped(kept);
        onChange(amountOf(kept));
      }}
    />
  );
}
