import { router } from 'expo-router';
const ROUTE_FOR = { event: (id: string) => `/event/${id}`, list: () => '/events' };
export const functionTable = (kind: 'event' | 'list', eventId: string) => router.push(ROUTE_FOR[kind](eventId));
