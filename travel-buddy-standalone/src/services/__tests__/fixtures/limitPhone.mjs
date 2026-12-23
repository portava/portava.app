// Native boundaries for rentABuddy.answerLimit.test.ts only. Like approachPhone.mjs, but with a sign-in that can be held.
const session = globalThis.__limitSession;
const now = async () => {
  await session.wait;
  return { data: { session: session.token ? { access_token: session.token } : null } };
};
export const isSupabaseConfigured = true;
export const authedClient = () => null;
export const rabDeviceHeaders = async () => ({});
export const supabase = {
  auth: {
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    getSession: now,
    refreshSession: now,
  },
};
