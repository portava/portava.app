import { router } from 'expo-router';
export const queryString = (event: { id: string }) => router.push(`/event/${event.id}?share=yes#top`);
