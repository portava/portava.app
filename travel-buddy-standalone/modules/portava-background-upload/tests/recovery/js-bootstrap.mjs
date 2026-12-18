// Worker entry ("the JS runtime"): install the resolution hooks, then load the runtime.
import { install } from './hooks.mjs';
install();
await import(new URL('./js-runtime.ts', import.meta.url).href);
