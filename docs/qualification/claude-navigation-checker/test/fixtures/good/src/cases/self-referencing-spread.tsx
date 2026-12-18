import { router } from 'expo-router';
let state: { route: string; n: number } = { route: '/events', n: 0 };
export function bump() { state = { ...state, n: state.n + 1 }; }
export const selfReferencingSpread = () => router.push(state.route);
