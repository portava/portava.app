import { router } from 'expo-router';
export const unreadParam = () => router.push({ pathname: '/events', params: { city: 'Da Nang' } });
