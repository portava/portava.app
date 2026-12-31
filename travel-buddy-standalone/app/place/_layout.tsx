import { RouteBackButton } from '../../src/components/ui/RouteBackButton.tsx';
import { Stack } from 'expo-router';
import { color } from '../../src/theme/tokens';

export default function PlaceLayout() {
  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: color.paperRaised },
        headerTintColor: color.ink,
        headerShadowVisible: false, headerTitleStyle: { fontSize: 18, fontWeight: '800' },
        headerBackVisible: false,
        headerLeft: () => <RouteBackButton bar fallback="/(tabs)/discovery" />,
      }}
    />
  );
}
