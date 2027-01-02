// Native boundaries for rentABuddy.approachAnswers.test.ts only.
const session = globalThis.__approachSession;
export const isSupabaseConfigured = true;
export const authedClient = () => null;
export const rabDeviceHeaders = async () => ({});
export const supabase = {
  auth: {
    onAuthStateChange(listener) {
      session.listener = listener;
      return { data: { subscription: { unsubscribe() {} } } };
    },
    getSession: async () => ({ data: { session: null } }),
    refreshSession: async () => ({ data: { session: session.token ? { access_token: session.token } : null } }),
  },
};
