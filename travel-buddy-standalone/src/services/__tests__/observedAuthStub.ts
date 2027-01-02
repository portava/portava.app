/** Jest SDK boundary for observedOwnerSessionFixture. No application imports. */
const listeners = new Set<unknown>();
export const isSupabaseConfigured = true;
export const supabase = { auth: {
  listeners,
  onAuthStateChange(listener: unknown) {
    listeners.add(listener);
    return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
  },
} };
