import { useLocalSearchParams } from 'expo-router';
export default function Events() { const { tab } = useLocalSearchParams<{ tab?: string }>(); return tab; }
