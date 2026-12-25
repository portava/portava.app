import React, { useState } from 'react';
import { TextInput, type TextInputProps } from 'react-native';
import { asTyped, parseTypedNumber } from '../../i18n/index.ts';

type Props = Omit<TextInputProps, 'value' | 'defaultValue' | 'onChange' | 'onChangeText'> & {
  /** null: the field is empty, or what stands in it is no amount. The form must not save that: it is not an amount of 0. */
  value: number | null;
  onChange: (value: number | null) => void;
  /** What stands in the field for an amount of 0 that nobody typed. */
  zero?: string;
  /** How many decimals the currency has. */
  decimals?: number;
};

/**
 * A field for an amount that its form keeps as a number. The field itself keeps what was typed: "12," is on the way to
 * "12,5" but means 12, and a field that shows the number again takes the comma away, so that 12,5 becomes 125.
 */
export function AmountInput({ value, onChange, zero = '', decimals = 2, ...input }: Props) {
  const [typed, setTyped] = useState<string | null>(null);
  const shown = typed !== null && parseTypedNumber(typed, decimals) === value ? typed : value === null ? '' : value === 0 ? zero : asTyped(value, decimals);
  return (
    <TextInput
      {...input}
      value={shown}
      onChangeText={(text) => {
        const kept = text.replace(/[^\d\u0660-\u0669\u06f0-\u06f9\uff10-\uff19.,\u066b\u066c\uff0c\uff0e\u3002]/g, '');
        setTyped(kept);
        onChange(parseTypedNumber(kept, decimals));
      }}
    />
  );
}
