import { router } from 'expo-router';
interface Row { route: string }
export const rows: Row[] = [{ route: '/language/en' }, { route: '/events' }];
export const sharedField = (row: Row) => router.push(row.route);
