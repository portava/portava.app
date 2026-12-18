import { router } from 'expo-router';
export const wrongIdKind = (event: { id: string }) => router.push(`/trip/${event.id}`);
