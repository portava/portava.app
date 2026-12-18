import { router } from 'expo-router';
const ROUTES = { events: '/events', trips: '/trips' } as const;
export const constantTable = () => router.push(ROUTES.events);
