import { router } from 'expo-router';
export const rabBoundary = (buddy: { id: string }) => router.push(`/buddy/${buddy.id}`);
