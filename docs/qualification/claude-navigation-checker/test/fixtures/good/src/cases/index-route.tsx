import { useRouter } from 'expo-router';
export function useIndexRoute() { const nav = useRouter(); return () => nav.push('/events'); }
