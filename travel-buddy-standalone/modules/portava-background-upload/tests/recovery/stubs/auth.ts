import { session } from './session-state.ts';
export async function getSessionUserId(): Promise<string | null> { return session()?.userId ?? null; }
