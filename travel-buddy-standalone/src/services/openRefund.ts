/**
 * A refund that support sent and whose answer is not known yet, kept on the device.
 *
 * It is written before the request leaves, and removed only by a definite answer. Until then the booking can only be asked
 * about that same refund, under the same key: the server then gives the answer to it, or makes it if it never arrived. A new
 * request would have a new key, and the traveller could be refunded twice.
 *
 * Any administrator on this device may ask again: the server binds support's key to the platform and not to the person.
 * Nothing about the traveller or the card is kept.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { z } from 'zod';

const schema = z.object({
  paymentId: z.string().min(1), amountMinor: z.number().int().positive(), currency: z.string().length(3),
  seenRemainingMinor: z.number().int().nonnegative(), seenFailedRefundIds: z.array(z.string()), alreadyHasMinor: z.number().int().nonnegative().optional(), requestKey: z.string().min(8),
});
export type OpenRefund = Readonly<z.infer<typeof schema>>;
const keyOf = (bookingId: string) => `rab.openRefund.v1:${bookingId}`;

/** Null: none is open. It throws where that cannot be read, and nothing may be refunded then. */
export async function readOpenRefund(bookingId: string): Promise<OpenRefund | null> {
  const raw = await AsyncStorage.getItem(keyOf(bookingId));
  return raw === null ? null : schema.parse(JSON.parse(raw));
}

/** Keeps `refund`, unless one is open already: then that one is returned and has to be asked about first. */
export async function keepOpenRefund(bookingId: string, refund: OpenRefund): Promise<OpenRefund> {
  const open = await readOpenRefund(bookingId);
  if (open) return open;
  await AsyncStorage.setItem(keyOf(bookingId), JSON.stringify(refund));
  return refund;
}

export async function closeOpenRefund(bookingId: string, requestKey: string): Promise<void> {
  if ((await readOpenRefund(bookingId))?.requestKey === requestKey) await AsyncStorage.removeItem(keyOf(bookingId));
}
