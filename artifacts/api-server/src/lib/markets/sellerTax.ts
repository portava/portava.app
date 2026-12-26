/** Who might have to file which form about what a Buddy earned. Planning brief, page 4. It calculates and files nothing, and it
 * never names the filer by itself: that follows from the contract and the way the money goes, and an adviser decides it. */
export interface UsYear { filer: 'platform' | 'provider' | 'undecided'; how: 'third_party_network' | 'direct_card' | 'direct_pay'; grossCents: number; transactions: number }
export type UsForm = { form: '1099-K' | '1099-NEC' | null; due: 'yes' | 'no' | 'undecided'; why: string };
export const K_GROSS_CENTS = 20_000_00, K_TRANSACTIONS = 200;
export function usFederalForm({ filer, how, grossCents, transactions }: UsYear): UsForm {
  if (![grossCents, transactions].every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error('usFederalForm: whole numbers, not below zero');
  if (filer === 'undecided') return { form: null, due: 'undecided', why: 'Who files is not decided yet.' };
  if (how === 'direct_pay') return { form: '1099-NEC', due: 'undecided', why: 'Paid directly as a contractor. The limit has to come from a tax adviser.' };
  if (how === 'direct_card') return { form: '1099-K', due: transactions > 0 ? 'yes' : 'no', why: 'Card payments have no lower limit.' };
  const over = grossCents > K_GROSS_CENTS && transactions > K_TRANSACTIONS;
  return { form: '1099-K', due: over ? 'yes' : 'no', why: over ? 'Over 20,000 dollars and over 200 payments in the year.' : 'Not over both limits. A state can have a lower one.' };
}
/** What a Buddy brings along decides whether the EU rules can matter at all. */
export const dac7Possible = (seller: { euResident: boolean | null }): boolean | null => seller.euResident;
