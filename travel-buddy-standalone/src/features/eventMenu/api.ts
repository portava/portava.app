import { z } from 'zod';
import { fetchOwnedApi } from '../../services/ownedApiRequest.ts';
import type { MessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts'; import { asTyped, formatAmount, formatWithCode, plainNumber, tr, currencyDecimals } from '../../i18n/index.ts';

export type Surface = 'pulse' | 'trip_planning';
export type Scope =
  | { surface: 'pulse'; city: string }
  | { surface: 'trip_planning'; city: string; tripId: string };
const uuid = z.string().uuid();
const epoch = z.number().int().nonnegative().safe();
const origin = z.object({ id: uuid, name: z.string() });
const current = z.object({
  id: uuid,
  session_id: uuid,
  origin: uuid,
  origin_name: z.string().nullable(),
  starts_s: epoch,
  ends_s: epoch,
  until_s: epoch,
  party: z.number().int(),
  budget_minor: epoch,
  currency: z.string(),
  menu_size: z.number().int(),
  interests: z.record(z.number()),
  requirements: z.array(z.string()),
  share_access: z.boolean().optional(),
  hidden_ids: z.array(uuid),
});
const editor = z.object({ nextCommand: uuid, current: current.nullable(), origins: z.array(origin) });
const consent = z.object({
  nextCommand: uuid,
  historyEnabled: z.boolean(),
  surface: z.enum(['pulse', 'trip_planning']),
  grant: z
    .object({ receipt: z.string(), granted_s: epoch, until_s: epoch, revoked_at: z.string().nullable() })
    .nullable(),
  disclosure: z.object({ version: z.string().min(1), text: z.string().min(1) }),
});
export type Editor = z.infer<typeof editor>;
export type Consent = z.infer<typeof consent>;
export type Origin = z.infer<typeof origin>;
function sessionPath(scope: Scope) {
  return scope.surface === 'pulse'
    ? '/api/pulse/event-menu/session'
    : `/api/trips/${encodeURIComponent(scope.tripId)}/plan/event-menu/session`;
}
const consentPath = (surface: Surface) => `/api/compass/settings/event-menu/${surface}/consent`;
async function read<T>(path: string, schema: z.ZodType<T>, owner: MessagingOwnerRequest) {
  const r = await fetchOwnedApi(path, { owner });
  if (!r.ok) throw new Error(tr('events.couldNotLoadCurrentSettingsTryAgain'));
  return schema.parse(await r.json());
}
async function write(path: string, command: string, body: object, owner: MessagingOwnerRequest) {
  const r = await fetchOwnedApi(path, { owner, method: 'POST', body: { ...body, command } });
  if (!r.ok)
    throw new Error(
      r.status === 409 ? tr('events.theSettingsChangedReviewCurrentValues') : tr('events.couldNotConfirmChange'),
    );
  const receipt = z
    .object({ command: uuid, status: z.enum(['published', 'replayed']) })
    .parse(await r.json());
  if (receipt.command !== command) throw new Error(tr('events.theReceiptDidNotMatchChange'));
}
export const readEditor = (s: Scope, query: string, owner: MessagingOwnerRequest) =>
  read(sessionPath(s) + '?' + new URLSearchParams({ city: s.city, search: query }), editor, owner);
export const saveSession = (s: Scope, command: string, terms: object, owner: MessagingOwnerRequest) =>
  write(sessionPath(s), command, terms, owner);
export async function readConsent(surface: Surface, owner: MessagingOwnerRequest) {
  const state = await read(consentPath(surface), consent, owner);
  if (state.surface !== surface) throw new Error(tr('events.theConsentScopeChanged'));
  return state;
}
export const saveConsent = (
  surface: Surface,
  command: string,
  decision: object,
  owner: MessagingOwnerRequest,
) => write(consentPath(surface), command, decision, owner);

function decimals(currency: string) {
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error(tr('events.enterThreeLetterCurrencyCode'));
  // Whole cents and whole dong: the amounts here are counted in the smallest unit of the currency, so its
  // decimals say what the last digits of such an amount mean.
  return currencyDecimals(currency);
}
export function minorAmount(text: string, currency: string) {
  const digits = decimals(currency);
  const m = /^(\d{1,16})(?:[.,](\d+))?$/.exec(plainNumber(text, digits)); // a keypad has one of the two, by its region
  if (!m || (m[2]?.length ?? 0) > digits) throw new Error(tr('events.enterValidBudgetSelectedCurrency'));
  const amount = Number(m[1] + (m[2] ?? '').padEnd(digits, '0'));
  if (!Number.isSafeInteger(amount)) throw new Error(tr('events.theBudgetTooLarge'));
  return amount;
}
export function displayAmount(minor: number | string, currency: string, point?: '.') {
  const digits = decimals(currency);
  const value = String(minor);
  const negative = value.startsWith('-');
  const raw = (negative ? value.slice(1) : value).padStart(digits + 1, '0');
  const text = (negative ? '-' : '') + (digits ? `${raw.slice(0, -digits)}.${raw.slice(-digits)}` : raw); return point ? text : asTyped(text, digits);
}

/** For reading: "USD 12.50", and "12,50 USD" in other languages. displayAmount() is the text a field starts with. */
export const moneyText = (minor: number | string, currency: string) => formatWithCode(displayAmount(minor, currency, '.'), currency);
/** The same where the currency is said elsewhere. */
export const amountText = (minor: number | string, currency: string) => formatAmount(displayAmount(minor, currency, '.'));
