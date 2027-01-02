import { useEffect } from 'react';
import { useLocalSearchParams, router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';

export default function ProfileHandleRedirect() {
  const { handle } = useLocalSearchParams<{ handle: string }>();

  useEffect(() => {
    if (handle) {
      router.replace(`/u/${encodeURIComponent(handle)}`);
    } else {
      returnToPreviousScreen('/');
    }
  }, [handle]);

  return null;
}
