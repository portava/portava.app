import { router } from 'expo-router';
export const objectDestination = (event: { id: string }) => router.push({ pathname: '/event/[id]', params: { id: event.id, share: 'link' } });
