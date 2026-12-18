import { router } from 'expo-router';
export function closeThenGo(close: () => void, href: string) { close(); setTimeout(() => router.push(href), 300); }
