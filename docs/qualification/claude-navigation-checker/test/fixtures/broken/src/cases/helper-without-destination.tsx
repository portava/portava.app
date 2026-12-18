import { router } from 'expo-router';
function go(href?: string) { router.push(href as string); }
export const withDestination = () => go('/events');
export const withoutDestination = () => go();
