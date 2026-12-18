import { onAuthStateChange } from './session-state.ts';
export const isSupabaseConfigured = true;
export const supabase = { auth: { onAuthStateChange } };
