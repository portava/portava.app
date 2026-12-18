import { useLocalSearchParams } from 'expo-router';
export default function TripScreen() { const { id } = useLocalSearchParams<{ id: string }>(); return id; }
