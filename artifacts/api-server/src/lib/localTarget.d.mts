/** Types of ./localTarget.mjs. See ./ciSupabaseGuard.d.mts for why the guards are plain JavaScript. */
export const SCRIPT_ADDRESSES: readonly string[];
export const APP_ADDRESSES: Readonly<Record<string, readonly string[]>>;
export function addressFault(address: string | undefined, protocols?: readonly string[]): string | null;
export function keyFault(value: string): string | null;
export function localTargetRefusal(env: NodeJS.ProcessEnv, args: readonly string[], nodeOptions?: readonly string[]): string | null;
