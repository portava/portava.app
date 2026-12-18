import { router } from 'expo-router';
export const dynamicTemplate = (event: { id: string }) => router.push(`/event/${event.id}`);
