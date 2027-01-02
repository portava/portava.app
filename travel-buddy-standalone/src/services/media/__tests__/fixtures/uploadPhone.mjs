// Native boundaries for postcardUploadDevice.test.ts and postcardUploadReconnect.test.ts
// only: React Native, the native file system, device storage and the sign-in client.
const phone = globalThis.__uploadPhone;

export const Platform = { get OS() { return phone.os; } };
export const AppState = { currentState: 'active', addEventListener: () => ({ remove() {} }) };

const listeners = new Set();
export const isSupabaseConfigured = true;
export const authedClient = () => null;
export const supabase = { auth: { listeners, onAuthStateChange(listener) {
  listeners.add(listener);
  return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
} } };

export const cacheDirectory = 'file:///cache/';
export const documentDirectory = 'file:///documents/';
export const FileSystemUploadType = { BINARY_CONTENT: 0 };
export const FileSystemSessionType = { BACKGROUND: 0, FOREGROUND: 1 };
export const EncodingType = { Base64: 'base64' };
export const getInfoAsync = async () => ({ exists: true, isDirectory: false, size: 5 });
export function createUploadTask(url, uri, options) {
  phone.tasks.push({ url, uri, sessionType: options.sessionType });
  return { uploadAsync: async () => ({ status: 200 }), cancelAsync: async () => {} };
}

/** The Android foreground service. Null is a build without it. */
export function requireOptionalNativeModule(name) { phone.services.push(name); return name === 'PortavaBackgroundUpload' ? phone.native ?? null : null; }

export default {};
