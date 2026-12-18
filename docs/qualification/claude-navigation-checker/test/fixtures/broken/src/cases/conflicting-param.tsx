import { router } from 'expo-router';
export const queryTwice = () => router.push('/events?tab=past&tab=next');
export const pathAndQuery = () => router.push('/event/1?id=2');
