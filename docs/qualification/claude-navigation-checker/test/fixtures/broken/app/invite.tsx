import { useLocalSearchParams } from 'expo-router';
export default function Invite() { const { token } = useLocalSearchParams<{ token: string }>(); return token; }
