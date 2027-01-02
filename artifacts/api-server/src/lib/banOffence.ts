/** What a ban was for. The team picks it with the ban, and it stands in the audit log beside the reason. The reason is free
 * text, and nothing may be decided from that. */
export const BAN_OFFENCES = ['spam', 'fake_information', 'harassment', 'scam', 'violence', 'sexual', 'child_safety', 'other'] as const;
export type BanOffence = (typeof BAN_OFFENCES)[number];
export const isBanOffence = (value: unknown): value is BanOffence => (BAN_OFFENCES as readonly unknown[]).includes(value);

/** The metadata of the audit row of a ban, with the offence that was sent. An older app sends none: then the ban has none. */
export function withBanOffence<M extends object>(body: unknown, metadata: M | undefined): { ok: true; metadata: (M & { offence?: BanOffence }) | undefined } | { ok: false; message: string } {
  const offence = (body as { offence?: unknown } | null | undefined)?.offence ?? null;
  if (offence === null) return { ok: true, metadata };
  return isBanOffence(offence) ? { ok: true, metadata: { ...(metadata as M), offence } } : { ok: false, message: `offence must be one of: ${BAN_OFFENCES.join(', ')}` };
}
