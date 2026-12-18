import { router } from 'expo-router';
export function guardedId(event: { id: string | null }) { if (!event.id) return; router.push(`/event/${event.id}`); }
