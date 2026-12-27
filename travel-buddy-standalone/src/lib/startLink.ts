import { Linking } from 'react-native';
import * as ExpoLinking from 'expo-linking';

/**
 * The link that started the app, or null.
 *
 * React Native reads it from the launch options. An iPhone app that lives in a scene gets none
 * there: the link follows in a call of its own, before JavaScript listens for it, and
 * getInitialURL() answers null. Expo keeps the link of that call, and the page router opens the
 * page from it. So the page of a password link opened, and nobody handled the link itself.
 */
export async function startLink(): Promise<string | null> {
  const launched = await Linking.getInitialURL().catch(() => null);
  return launched || ExpoLinking.getLinkingURL() || null;
}
