import { router } from 'expo-router';
export const noParams = () => router.push({ pathname: '/event/[id]' });
export const undefinedParam = () => router.push({ pathname: '/event/[id]', params: { id: undefined } });
export const bracketsLeftIn = () => router.push('/event/[id]');
