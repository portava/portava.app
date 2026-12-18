import { router } from 'expo-router';
export const literalUnion = (tab: 'events' | 'trips') => router.push(`/${tab}`);
