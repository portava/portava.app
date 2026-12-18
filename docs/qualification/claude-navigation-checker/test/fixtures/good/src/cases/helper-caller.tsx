import { closeThenGo } from './go-helper';
export const helperCaller = (close: () => void) => closeThenGo(close, '/events');
