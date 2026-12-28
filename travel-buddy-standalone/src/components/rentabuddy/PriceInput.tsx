import React, { useState } from 'react';
import type { TextInputProps } from 'react-native'; import { DraftInput } from '../ui/Modal.tsx';
import { typedNumber } from '../../lib/typedNumber.ts';

const dollars = (text: string) => typedNumber(text) ?? 0;

/**
 * A price in dollars. The field keeps what was typed: made from the number again at every key it lost the point of "12.",
 * and "12.50" became 1250. The form gets the number, and 0 while there is no amount in the field.
 */
export function PriceInput({ usd, onChange, ...field }: { usd: number; onChange: (usd: number) => void } & Omit<TextInputProps, 'value' | 'onChange' | 'onChangeText' | 'keyboardType'>) {
  const [typed, setTyped] = useState('');
  return (
    <DraftInput {...field} keyboardType="decimal-pad" value={typed !== '' && dollars(typed) === usd ? typed : usd > 0 ? String(usd) : ''}
      onChangeText={(text) => { setTyped(text); onChange(dollars(text)); }} />
  );
}
