import { router, useLocalSearchParams } from 'expo-router';
export default function EventScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <><b onClick={() => router.back()}>{id}</b><i onClick={() => router.push('/event/next')} /></>;
}
