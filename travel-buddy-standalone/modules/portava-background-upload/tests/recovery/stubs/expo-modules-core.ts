// requireOptionalNativeModule('PortavaBackgroundUpload') → the bridge to the native model.
import { addNativeListener, callNative } from './bridge.ts';
const call = (fn: string) => (...args: unknown[]) => callNative(fn, args);
const portava = {
  bindAsync: call('bindAsync'), wasCancelledAsync: call('wasCancelledAsync'), cancelOwnerAsync: call('cancelOwnerAsync'),
  clearAsync: call('clearAsync'), cancelAsync: call('cancelAsync'), uploadAsync: call('uploadAsync'),
  addListener: (event: string, listener: (p: unknown) => void) => addNativeListener(event, listener),
};
export function requireOptionalNativeModule<T>(name: string): T | null { return name === 'PortavaBackgroundUpload' ? (portava as unknown as T) : null; }
export function requireNativeModule<T>(name: string): T { const m = requireOptionalNativeModule<T>(name); if (!m) throw new Error(`Cannot find native module '${name}'`); return m; }
