import { router } from 'expo-router';
export const encodedRuntimeId = (event: { id: string }) => router.push(`/event/${encodeURIComponent(event.id)}`);
export const encodedSlash = () => router.push('/event/db%2F42');
