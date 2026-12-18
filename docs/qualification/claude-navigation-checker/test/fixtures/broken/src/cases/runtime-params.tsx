import { router } from 'expo-router';
export const runtimeParams = (params: any) => router.push({ pathname: '/event/[id]', params });
