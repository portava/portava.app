import { router } from 'expo-router';
export async function runtimeServerValue(load: () => Promise<{ actionUrl: string }>) { const n = await load(); router.push(n.actionUrl); }
