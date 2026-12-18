import { router } from 'expo-router';
export const emptyId = (event: { id?: string }) => router.push(`/event/${event.id ?? ''}`);
