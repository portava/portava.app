import { router } from 'expo-router';
export const runtimePicksScreen = (name: string) => router.push(`/${name}`);
