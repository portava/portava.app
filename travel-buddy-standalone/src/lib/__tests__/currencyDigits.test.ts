/**
 * currencyDigits: one fixed number of decimals for each currency, the server's.
 *
 * Every amount of money crosses the network as whole minor units. Intl answers
 * how many decimals they have for its own device only: here, as in a new browser,
 * 0 for IDR, HUF or COP, where an iPhone and the server say 2. So a rule that
 * asks Intl fails here at those currencies.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CURRENCY_DIGITS, currencyDigits, dollarsText, minorToTyped, typedToMinor } from '../currencyDigits.ts'; import { setPhoneDecimalSign } from '../../i18n/typedNumbers.ts'; import { formatMinorUnits } from '../../i18n/index.ts';

const APP = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const PROVIDER = 'artifacts/api-server/src/services/payments/PaymentProvider.ts';

describe('the decimals are the server\'s', () => {
  const server = readFileSync(join(APP, '..', PROVIDER), 'utf8');

  test('the two tables name the same currencies with the same numbers', () => {
    const table = /CURRENCY_MINOR_UNIT_EXCEPTIONS\b[^{]*\{([^}]*)\}/.exec(server);
    assert.ok(table, `CURRENCY_MINOR_UNIT_EXCEPTIONS found in ${PROVIDER}`);
    const theirs = Object.fromEntries([...table[1].matchAll(/\b([A-Z]{3}): (\d)/g)].map((m) => [m[1], Number(m[2])]));
    assert.equal(theirs.JPY, 0, 'the server\'s table was read');
    assert.deepEqual({ ...CURRENCY_DIGITS }, theirs);
  });

  test('every other currency has two on both sides', () => {
    assert.match(server, /CURRENCY_MINOR_UNIT_EXCEPTIONS\[currency\] as number\) : 2;/, 'the server\'s rule for the rest changed');
    for (const currency of ['USD', 'EUR', 'IDR', 'HUF', 'COP', 'PKR', 'THB', 'XYZ', 'constructor']) assert.equal(currencyDigits(currency), 2, currency);
  });
});

test('a price shows all the decimals of its currency, on every device', () => {
  const shown = (minor: number, currency: string) => formatMinorUnits(minor, currency).replace(/\s/g, ' ');
  assert.equal(shown(15000000, 'IDR'), 'IDR 150,000.00');
  assert.equal(shown(1500000, 'IQD'), 'IQD 1,500.000');
  assert.equal(shown(1250, 'USD'), '$12.50');
  assert.equal(shown(900, 'JPY'), '¥900');
  assert.equal(formatMinorUnits(1250, 'USD', { currencyDisplay: 'code' }).replace(/\s/g, ' '), 'USD 12.50');
});

test('no code of the app asks Intl for the decimals of a currency', () => {
  const asking: string[] = [];
  for (const root of ['src', 'app', 'components']) {
    for (const entry of readdirSync(join(APP, root), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) continue;
      const file = join(entry.parentPath, entry.name);
      if (/resolvedOptions\(\)\s*\.\s*m(ax|in)imumFractionDigits/.test(readFileSync(file, 'utf8'))) asking.push(file.slice(APP.length + 1));
    }
  }
  assert.deepEqual(asking, [], 'use currencyDigits() of src/lib/currencyDigits.ts');
});

test('a price in dollars has either no cents or two of them', () => {
  assert.deepEqual([35, 12.5, 0, 1250.75, 20.1 + 0.2].map(dollarsText), ['$35', '$12.50', '$0', '$1250.75', '$20.30']);
});

test('an amount that is there already is read back as itself, whichever decimal sign the keypad of the phone has', () => {
  try {
    for (const sign of ['.', ',']) {
      setPhoneDecimalSign(sign);
      for (const [minor, currency] of [[12500, 'TND'], [12000, 'KWD'], [4005, 'USD'], [500, 'JPY']] as const) {
        const typed = minorToTyped(minor, currency);
        assert.equal(typedToMinor(typed, currency), minor, `${typed} ${currency}`);
        assert.ok(currency === 'JPY' || typed.includes(sign), typed);
      }
    }
  } finally { setPhoneDecimalSign(null); }
});
