import { hasPendingLinkLogin } from '../src/lib/postAuthRedirect.ts';
import { Redirect } from 'expo-router';
import { useSession } from '../src/context/SessionContext';
import { GateWait } from '../src/components/GatePage.tsx';
import { BuildProblem } from '../src/components/DeploymentMisconfiguredScreen.tsx';

/**
 * Entry gate. While we resolve the session: the mark, on the ground of the launch image. Then:
 * - Supabase configured + not signed in -> sign-in screen
 * - signed in -> the app
 * - backend not configured:
 *     dev builds  -> the app on mock data (previous behavior, kept for local work)
 *     prod builds -> fail loud with a full-screen configuration error; silently
 *                    booting into mock-data tabs would look like data loss.
 */
export default function Index() {
  'use no memo'; // A login can start or finish while the entry screen stays mounted.
  const { isAuthed, loading, configured } = useSession();

  if (configured && loading) return <GateWait />;

  // Production build without a configured backend: render a clear error state
  // instead of redirecting into the mock-data app.
  if (!configured && !__DEV__) {
    return (
      <BuildProblem title="App not configured" longest="configured" problem="This build of Rumazi is missing its server configuration, so it can't sign you in or load your data." testID="app-not-configured">
        Please install the latest version from the store. If the problem persists, contact support.
      </BuildProblem>
    );
  }

  // Dev builds without a backend fall back to the app on mock data (previous behavior).
  if (configured && (!isAuthed || hasPendingLinkLogin())) {
    return <Redirect href="/(auth)/sign-in" />;
  }

  return <Redirect href="/(tabs)" />;
}
