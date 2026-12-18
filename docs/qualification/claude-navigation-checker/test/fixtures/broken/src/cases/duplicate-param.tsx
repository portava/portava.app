import { router } from 'expo-router';
export const duplicateParam = (a: string, b: string) => router.push(`/events?tab=${a}&tab=${b}`);
