import { useLocalSearchParams } from 'expo-router';
export default function EventScreen() { const { id, share } = useLocalSearchParams<{ id: string; share?: string }>(); return id + (share ?? ''); }
