import { router } from 'expo-router';
export const nullableId = (event: { id: string | null }) => router.push(`/event/${event.id}`);
