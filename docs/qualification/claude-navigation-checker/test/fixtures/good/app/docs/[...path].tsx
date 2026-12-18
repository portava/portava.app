import { useLocalSearchParams } from 'expo-router';
export default function Docs() { const { path } = useLocalSearchParams(); return path; }
