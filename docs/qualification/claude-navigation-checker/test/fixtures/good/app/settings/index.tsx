import { router } from 'expo-router';
export default function Settings() {
  return [() => router.push('./privacy'), () => router.push('../events')];
}
