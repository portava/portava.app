import { Pressable } from 'react-native';
import { router } from 'expo-router';
export function Twins() {
  return <>
    <Pressable onPress={() => router.push('/events')}>Right door</Pressable>
    <Pressable onPress={() => router.push('/events')}>Wrong door</Pressable>
  </>;
}
