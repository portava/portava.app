import { useCallback, useEffect, useState, type PropsWithChildren } from 'react';
import { Stack, router, usePathname, useRootNavigationState } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as Sentry from '@sentry/react-native';
import { redactCrashEvent } from '../src/lib/crashInputPrivacy.ts';
import { jsOnlySentry } from '../src/lib/jsOnlySentry.ts';
// Register the geofence task at module root, before any startGeofencingAsync call.
import '../src/tasks/geofenceExitTask';
import '../src/tasks/checkpointArrivalTask';
import '../src/platform/input-assistance/voice/installOnDeviceSpeech';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { Platform, Linking, AppState } from 'react-native';

// Initialize Sentry as early as possible — before any component tree mounts —
// so that JS errors during startup are captured (not native crashes: jsOnlySentry.ts).
// EXPO_PUBLIC_SENTRY_DSN must be set in the EAS / Replit environment secrets.
// When the DSN is absent (e.g. local dev without the secret) Sentry is a no-op.
const startupSentryDsn = sentryDsnFor(process.env.EXPO_PUBLIC_DEPLOYMENT_ENV, process.env.EXPO_PUBLIC_SENTRY_DSN);
if (startupSentryDsn) Sentry.init({
  dsn: sentryDsnFor(process.env.EXPO_PUBLIC_DEPLOYMENT_ENV, process.env.EXPO_PUBLIC_SENTRY_DSN), // a beta build: only an allowlisted beta DSN (deploymentConsistency.ts)
  // Disable Sentry in dev mode to keep the local console clean.
  enabled: !__DEV__,
  // Crash reports only (owner, 27 December 2026): no performance samples, and so no
  // tracing headers on requests. Leave tracesSampleRate and tracesSampler out.
  sendDefaultPii: false,
  attachScreenshot: false,
  attachViewHierarchy: false,
  ...jsOnlySentry, // native SDK off, breadcrumbs redacted
  beforeSend: redactCrashEvent,
  beforeSendTransaction: redactCrashEvent,
});

// Warn loudly in non-dev builds when the DSN is missing so the misconfiguration
// is visible in EAS build logs and device consoles rather than silently dropping
// all crash reports.
if (!__DEV__ && !startupSentryDsn) {
  // eslint-disable-next-line no-console
  console.warn(
    '[Sentry] EXPO_PUBLIC_SENTRY_DSN is absent or invalid — crash reporting is disabled for this build. ' +
    'Add the secret to the EAS production build profile to enable error tracking.',
  );
}
import { PlanPickerControllerProvider } from '../src/components/PlanPickerController';
import { AvailabilityProvider } from '../src/context/AvailabilityStore';
import { SessionProvider, useSession } from '../src/context/SessionContext';
import { LocationProvider } from '../src/context/LocationContext';
import { LanguagePreferenceProvider } from '../src/context/LanguagePreferenceContext';
import { usePushToken } from '../src/hooks/usePushToken';
import { useNotificationStream } from '../src/hooks/useNotifications';
import { useNotificationHandler } from '../src/hooks/useNotificationHandler';
import { useCompassFrontload } from '../src/hooks/compass/useCompassFrontload';
import { CompassProvider } from '../src/context/CompassContext';
import { color } from '../src/theme/tokens';
import { NotificationToastProvider } from '../src/components/NotificationToast';
import { StampEarnedToastProvider } from '../src/components/stamps/StampEarnedToast';
import { StampAnimationProvider } from '../src/context/StampAnimationContext';
import { setNotificationHandler } from '../src/lib/safeNotifications'; import { serverReminderArrived } from '../src/components/layover/layoverReturnAlerts'; import { phoneAlertBehavior, setOpenPage } from '../src/lib/foregroundAlerts.ts'; import { registerCallNotificationChannel } from '../src/lib/callNotificationChannel'; // the call channel (id, importance, legacy-id deletion) — on this line so no cited line moves
import { BlockedIdsProvider } from '../src/context/BlockedIdsContext';
import { CallProvider } from '../src/context/CallContext';
import { TrailHistoryProvider } from '../src/context/TrailHistoryContext';
import { FeatureFlagsProvider } from '../src/context/FeatureFlagsContext';
import { CallRealtimeBinding } from '../src/components/calls/CallRealtimeBinding';
import { CallSurface } from '../src/components/calls/CallSurface';
import { BrowserHost } from '../src/components/browser/BrowserHost.tsx';
import { createLiveKitBridge } from '../src/services/livekitBridge';
import { HiddenChoiceToast } from '../src/components/compass/HiddenChoiceToast'; import { AccountStatusGate } from '../src/components/AccountStatusGate'; import { headerBack } from '../src/components/RoundHeaderBack.tsx';
import { AgeGate } from '../src/components/AgeGate'; import { EndedLogin } from '../src/navigation/EndedLogin.tsx';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { reportCrash } from '@/src/lib/crashReporter';
import { useCryptoInit } from '../src/hooks/useCryptoInit';
import { observeRecovery, presentRecovery } from '../src/services/passwordRecovery.ts'; import { startLink } from '../src/lib/startLink.ts';
import { installWallAnalytics } from '../src/features/wall/services/installWallAnalytics';
import { PassportTelemetrySetup } from '../src/features/passport/PassportTelemetrySetup';
import { installInputTelemetry } from '../src/platform/input-assistance/services/installInputTelemetry';
import { installInputPolicySync } from '../src/platform/input-assistance/services/installInputPolicySync';
import { installLocalRecents } from '../src/platform/input-assistance/services/installLocalRecents';
import { installInputTelemetryTransport } from '../src/platform/input-assistance/services/telemetryTransport';
import { installOutcomeConsentSync } from '../src/platform/input-assistance/services/outcomeLearningTransport';
import { registerGeographicFields } from '../src/platform/input-assistance/geographic/geoFields';
import { installSensingCapture } from '../src/services/sensing/installSensingCapture';
/**
 * Session-aware root crash boundary. Sits inside SessionProvider so it can
 * attach the current userId to crash reports without exposing any PII.
 */
function RootCrashHandler({ children }: PropsWithChildren) {
  const { userId } = useSession();
  const handleError = useCallback(
    (error: Error, stack: string) => {
      reportCrash(error, stack, { userId: userId ?? undefined });
    },
    [userId],
  );
  return (
    <ErrorBoundary onError={handleError}>
      {children}
    </ErrorBoundary>
  );
}

function CompassFrontloadSetup() {
  useCompassFrontload();
  return null;
}

function CryptoSetup() {
  useCryptoInit();
  return null;
}

/**
 * Installs the Wall's real §32 analytics transport once at boot, so the Wall's
 * client-only events reach the pipeline instead of the dev-only console sink.
 * Also loads the server-authoritative Intelligence-Contribution consent snapshot
 * that gates real-world-outcome signals (fail-closed until it resolves).
 */
function WallAnalyticsSetup() {
  useEffect(() => {
    const analytics = installWallAnalytics();
    return () => analytics.dispose();
  }, []);
  return null;
}

/**
 * §44 Input Intelligence telemetry — attach the platform's telemetry sink to the
 * real batched/authenticated transport once at boot.
 *
 * Until this mounted, `platform/input-assistance/services/inputTelemetry.ts`
 * kept its default `() => {}` sink in EVERY build of the app, and the twelve §44
 * events `SmartInput` and `useInputAssistance` emit were produced and discarded
 * inside the function call. `docs/architecture/census-input-intelligence.md` §3
 * fact 5 records that as the deployment reality that decides whether the §44
 * column means anything at all.
 *
 * The privacy argument for attaching this unconditionally — no account id, no
 * raw text, four enforcement points — is written out in
 * `installInputTelemetry.ts`'s header, and the gate belongs there if it is ever
 * revised. Note that migration 2950 is still unapplied everywhere, so today the
 * ingest refuses the batch with 503 and the batcher drops and COUNTS it.
 */
/**
 * §48 / G340 — attach the policy sync once at boot.
 *
 * THIS IS THE LINE THAT MAKES THE CLIENT OBEY THE SERVER. Without it,
 * `sharedPolicyStore` is never filled and every context resolves to the
 * conservative policy forever: fields render as plain inputs and no assistance
 * ever appears. That is a safe failure, not a silent one — but it IS the whole
 * feature, so this mount is load-bearing in a way the telemetry mount is not.
 *
 * It also owns the other direction. On sign-out and on account switch the sync
 * drops the policy snapshot AND clears `sharedSuggestionCache`, whose `clear()`
 * previously had no caller anywhere in the app. Before this, two people signing
 * in on the same device shared one process-global map of suggestion lists keyed
 * by the text that produced them.
 *
 * Mounted ABOVE the field registrations below on purpose: those build policies
 * from context descriptors, and a descriptor is only non-conservative once this
 * has run. Ordering is not load-bearing for correctness (a field re-resolves
 * its policy when the store changes), but it avoids a needless conservative
 * pass on the very first frame.
 */
function InputPolicySyncSetup() {
  useEffect(() => {
    const unsubscribe = installInputPolicySync();
    return () => unsubscribe();
  }, []);
  return null;
}

/**
 * §32 G199 — attach the DEVICE-LOCAL recents store once at boot.
 *
 * `localZeroState` replays this session's explicit accepts so a cold or offline
 * open of a picker shows what the user already chose. Until this mount, that
 * memory died with the process: an app RESTART had nothing local, which is the
 * half census G199 was still open on.
 *
 * Mounted BELOW `InputPolicySyncSetup` on purpose. That one owns the account
 * lifecycle and, on a sign-out or account switch, erases this store — so it
 * must be listening before a stale device blob could be read back under the
 * wrong viewer. Hydration is fail-soft: an unreadable or expired device blob
 * restores nothing, and the app behaves exactly as it did before this line.
 *
 * The teardown UNBINDS without erasing: a root remount must not cost a user
 * their recents. Erasing is the account change's job, and only its job.
 */
function LocalRecentsSetup() {
  useEffect(() => installLocalRecents(), []);
  return null;
}

function InputTelemetrySetup() {
  useEffect(() => {
    const handle = installInputTelemetry({
      createBatcher: () => installInputTelemetryTransport(),
      appState: AppState,
    });
    // OD-INPUT-1: bind the outcome-learning consent gate to the session. Closed
    // until THIS account's opt-in is read; closed again on every account change.
    const stopOutcomeConsent = installOutcomeConsentSync();
    return () => {
      stopOutcomeConsent();
      handle.dispose();
    };
  }, []);
  return null;
}

/**
 * §5/§52 — register the geographic fields' policies once at boot.
 *
 * `registerGeographicFields()` has existed, been idempotent and been
 * unit-tested since Phase 2, and was called from NO non-test file in the app.
 * Every geographic surface therefore resolved a DEFAULT policy built from its
 * context descriptor instead of its registered one — or, where a screen passed
 * no context at all, nothing. §50's field inventory records `geo.city` as
 * UNMOUNTED for exactly this reason.
 *
 * It is a pure registry operation — no React state, no network, no I/O — so it
 * runs at module-mount cost and is safe to call before anything renders. The
 * function's own latch makes a re-mounting root layout a no-op, and a field a
 * test already registered is left untouched.
 */
function GeographicFieldsSetup() {
  useEffect(() => {
    registerGeographicFields();
  }, []);
  return null;
}

/**
 * §4.1 — attach the ON-DEVICE sensing capture loop once at boot.
 *
 * THIS IS THE LINE THAT MAKES THE DEVICE A SENSOR. Without it
 * `src/lib/sensing/*` and `src/services/sensing/*` are a tree nothing imports,
 * which is exactly the state the sensing census records for S28: "no client
 * capture module produces the nine named features". The reduction, the privacy
 * boundary and the transport are all unit-tested, and none of that would mean
 * anything if no build ever ran them.
 *
 * It is fail-closed twice over before it samples anything:
 * `installSensingCapture` starts nothing without an API base AND without valid
 * server-authoritative Intelligence-Contribution consent, and it re-checks that
 * consent on every foreground. Acoustic sensing stays off unless the SEPARATE
 * `sensing.acoustic.energy` grant is held — the microphone Portava already has
 * for calls and video buys nothing there (§4.1).
 *
 * Nothing leaves the handset but buckets: see
 * `src/lib/sensing/contributionPayload.ts` and the privacy test beside it.
 */
function SensingCaptureSetup() {
  useEffect(() => {
    const handle = installSensingCapture();
    return () => handle.dispose();
  }, []);
  return null;
}

function PushSetup() {
  usePushToken();
  useNotificationStream();
  useNotificationHandler();
  const openPage = usePathname();
  useEffect(() => { setOpenPage(openPage); }, [openPage]);

  // Register the foreground notification handler after mount via the safe
  // wrapper. This avoids crashing at module load if the native half of
  // expo-notifications is absent in the current build.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    setNotificationHandler({
      handleNotification: async (notification) => { void serverReminderArrived(notification.request.content.data); return phoneAlertBehavior(notification.request.content.data); },
    });

    // Register the Android notification channel for incoming calls.
    // This must be done at runtime so the OS creates the channel with the
    // correct importance before the first FCM message arrives. The id, the
    // importance (expo's AndroidImportance.MAX, from the enum — a literal 5
    // was expo's DEFAULT) and the deletion of the old `incoming_calls` id that
    // earlier builds created at DEFAULT all live in callNotificationChannel.ts.
    void registerCallNotificationChannel();
    // Android fixes a channel's importance when the channel is first created,
    // so raising it under the old id would change nothing on any install that
    // already ran the app: the channel moved to a new id instead, and the
    // server's call.incoming push names that id. A push naming a channel this
    // device does not have yet falls back to the default channel — what every
    // Android install got before — so the two can ship in either order.
    // Tests: src/lib/__tests__/callNotificationChannel.component.test.ts.
  }, []);

  return null;
}

// Created once at module scope — null in Expo Go/web, where CallContext then
// fails gracefully ("Calling is not available in this build yet.").
const livekitBridge = createLiveKitBridge();

import { wakeStagingApi } from '../src/lib/stagingWake.ts';

function RootLayoutApp() { // the app; RootLayout (at the foot) renders it only when the build is consistent
  useEffect(() => {
    if (process.env.EXPO_PUBLIC_API_BASE_URL !== 'https://rumazi-staging.onrender.com') return;
    void wakeStagingApi();
    const activation = AppState.addEventListener('change', state => {
      if (state === 'active') void wakeStagingApi();
    });
    return () => activation.remove();
  }, []);
  const [recoveryRequest, requestForm] = useState(0);
  useEffect(() => {
    const recovery = observeRecovery(() => requestForm(n => n + 1));
    let warmLink = false;
    const sub = Linking.addEventListener('url', ({ url }) => {
      warmLink = true;
      void recovery.handleLink(url);
    });
    void startLink().then(url => {
      if (url && !warmLink) void recovery.handleLink(url);
    }).catch(() => {});
    return () => { sub.remove(); recovery.dispose(); };
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <FeatureFlagsProvider>
        <SessionProvider>
        <TrailHistoryProvider>
          <BlockedIdsProvider>
          <CompassProvider>
          <LanguagePreferenceProvider>
          <LocationProvider>
            <AvailabilityProvider>
              <PlanPickerControllerProvider>
                <NotificationToastProvider>
                <StampEarnedToastProvider>
                  <StampAnimationProvider>
                  <RootCrashHandler>
                    <AccountStatusGate>
                      <AgeGate>
                      <CallProvider bridge={livekitBridge}>
                      <CallRealtimeBinding />
                      <PushSetup />
                      <CryptoSetup />
                      <PassportTelemetrySetup />
                      <InputPolicySyncSetup />
                      <LocalRecentsSetup />
                      <InputTelemetrySetup />
                      <GeographicFieldsSetup />
                      <SensingCaptureSetup />
                      <MediaUploadResumeSetup />
                      <MediaOfflineWarmupSetup /><PlaybackAudioModeSetup />
                      <CompassFrontloadSetup />
                      <WallAnalyticsSetup />
                      <StatusBar style="dark" />
                      <Stack
                        screenOptions={{
                          headerShown: false, headerShadowVisible: false, headerTintColor: color.ink, headerTitleStyle: { fontSize: 18, fontWeight: '800' }, headerBackTitle: 'Back', // else iOS writes the name of the page below, "(tabs)", on the back button
                          freezeOnBlur: false, // on a phone either: see hiddenPages.test.ts, frozen pages made the whole app hang
                          contentStyle: { backgroundColor: color.paper },
                          animation: 'slide_from_right',
                        }}
                      >
                        <Stack.Screen name="(tabs)" />
                        <Stack.Screen name="(auth)" />
                        <Stack.Screen name="create" options={{ animation: 'slide_from_bottom', gestureEnabled: false }} />{/* No swipe may close the composer: only its own X keeps the draft and waits while a post or a photo is being saved. Not a sheet either: iOS shows every page opened above a sheet as another sheet, with a strip left free on top and no swipe back. */}
                        <Stack.Screen name="notifications" />{/* Not a sheet: the page a notice opens would be one too (see create). */}
                        <Stack.Screen name="compass-preferences" />{/* Never `presentation: 'card'`: it is the default, and named here it puts the page out of sight below an open sheet. */}
                        <Stack.Screen name="compass-memories" />
                        <Stack.Screen name="safety-number" options={{ presentation: 'modal', headerShown: false }} />
                        {/* Intelligence Gathering capture surfaces (flag-gated, off by default) */}
                        <Stack.Screen name="intel/quick-signal" options={{ presentation: 'modal' }} />
                        <Stack.Screen name="intel/trail" options={{ presentation: 'modal' }} />
                        <Stack.Screen name="intel/moment" options={{ presentation: 'modal' }} />
                        <Stack.Screen name="settings/intel-prompts" /><Stack.Screen name="media/add-gem" options={{ presentation: 'transparentModal', animation: 'slide_from_bottom', contentStyle: { backgroundColor: 'transparent' } }} />{/* owner's iPhone 2026-10-22: unregistered, add-gem pushed as an opaque card and a grey band showed above its sheet instead of the Media tab; a transparent modal keeps the tab visible under the dimmed backdrop. Shares this line so no cited line moves */}
                        {/* The pages with the phone's own title bar have it from the first moment. A page above a sheet is a sheet too, and there a bar that
                            is switched on from inside builds the page anew, which switches it off and on again, without an end: the whole app fell to its error page. */}
                        <Stack.Screen name="recaps/[id]" options={{ title: 'Travel recap', headerShown: true, headerLeft: headerBack('/(tabs)/trips') }} />
                        <Stack.Screen name="route/[id]" options={{ title: 'Route', headerShown: true, headerLeft: headerBack('/(tabs)/trips') }} />
                        <Stack.Screen name="shared-moments/[id]" options={{ title: 'Shared Moment', headerShown: true }} />
                        <Stack.Screen name="roam/activity" options={{ title: 'Roam activity', headerShown: true }} />
                        <Stack.Screen name="roam/calendar" options={{ title: 'Roam calendar', headerShown: true, headerLeft: headerBack('/(tabs)/media') }} />
                        <Stack.Screen name="roam/communities" options={{ title: 'Community follows', headerShown: true }} />
                        <Stack.Screen name="roam/live-plans" options={{ title: 'Live Plans', headerShown: true, headerLeft: headerBack('/(tabs)/media') }} />
                        <Stack.Screen name="roam/offer/[token]" options={{ title: 'Your outing offer', headerShown: true, headerLeft: headerBack('/(tabs)/media') }} />
                        <Stack.Screen name="roam/outing/[id]" options={{ title: 'Outing details', headerShown: true, headerLeft: headerBack('/(tabs)/media') }} />
                        <Stack.Screen name="roam/recap/[id]" options={{ title: 'Outing recap', headerShown: true, headerLeft: headerBack('/(tabs)/media') }} />
                      </Stack>
                      <RecoveryNavigation request={recoveryRequest} /><EndedLogin /><HiddenChoiceToast />
                      <BrowserHost /><CallSurface /><CompactPlaybackHost />{/* §6.3 T62: the one thread-video player — after the Stack, outside every list */}
                      </CallProvider>
                      </AgeGate>
                    </AccountStatusGate>
                  </RootCrashHandler>
                  </StampAnimationProvider>
                </StampEarnedToastProvider>
                </NotificationToastProvider>
              </PlanPickerControllerProvider>
            </AvailabilityProvider>
          </LocationProvider>
          </LanguagePreferenceProvider>
          </CompassProvider>
          </BlockedIdsProvider>
        </TrailHistoryProvider>
        </SessionProvider>
        </FeatureFlagsProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/**
 * Media §37 — resume the app-level postcard upload queue at launch and on every
 * return to the foreground, so an upload interrupted by a closed screen, a
 * backgrounded app or a killed process continues from what the server already
 * holds. Runs on either transport: while uploadTransportFlag.ts is off (it
 * ships off) each file is one foreground upload, without resumable parts or OS
 * background transfer. Defined and imported at the TAIL so no line above
 * moves — census documents cite this file by line.
 */
function MediaUploadResumeSetup() {
  useEffect(() => installPostcardUploadResume(AppState), []);
  return null;
}
import { installPostcardUploadResume } from '../src/services/media/postcardUploadDevice';

/**
 * Media §39 — pre-cache the signed-in user's saved places and current trips
 * for offline use, on launch and on each foreground (throttled). Installed only
 * while MEDIA_WORLD_SHELL_ENABLED is on: the offline surfaces are the World
 * lenses, and no request or storage is spent for a surface nobody can open.
 * Defined at the tail with its imports, for the same reason as the setup above.
 */
function MediaOfflineWarmupSetup() {
  const { isEnabled } = useFeatureFlags();
  const shellOn = isEnabled('MEDIA_WORLD_SHELL_ENABLED');
  useEffect(() => (shellOn ? installMediaOfflineWarmup(AppState) : undefined), [shellOn]);
  return null;
}
import { useFeatureFlags } from '../src/context/FeatureFlagsContext';
import { installMediaOfflineWarmup } from '../src/services/media/mediaOfflineDevice';

/**
 * Video and sound play through the iPhone's ringer switch, out of the speaker.
 * Without this the session ran on expo-av's default (Ambient), so a phone on
 * silent played every video with no sound — src/services/audio/playbackAudioMode.ts.
 * Defined at the tail with its import, for the same reason as the setups above.
 */
function PlaybackAudioModeSetup() {
  useEffect(() => { void applyPlaybackAudioMode(); void sweepRecordings(Date.now()); void sweepHighlightShares(); }, []); // and what was left behind goes: voice messages of a stopped app, files of old shares
  return null;
}
import { applyPlaybackAudioMode } from '../src/services/audio/playbackAudioMode'; import { sweepRecordings } from '../src/features/telegraph/voice/recordingFiles'; import { sweepHighlightShares } from '../src/services/highlightShareDevice';

// ── Deployment consistency gate ─────────────────────────────────────────────
// Appended at the foot so every line the censuses cite keeps its number; ES
// imports are hoisted. A build whose database and API belong to different
// deployments (beta vs production, either way round) shows an error screen and
// never starts the app — src/lib/deploymentConsistency.ts. Literal
// process.env.EXPO_PUBLIC_* reads, so Expo inlines them.
import { deploymentConsistencyProblem, sentryDsnFor } from '../src/lib/deploymentConsistency';
import { DeploymentGate } from '../src/components/DeploymentMisconfiguredScreen';

const DEPLOYMENT_PROBLEM = deploymentConsistencyProblem({
  supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL,
  apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL,
  webOrigin: process.env.EXPO_PUBLIC_WEB_ORIGIN,
  deploymentEnv: process.env.EXPO_PUBLIC_DEPLOYMENT_ENV,
  publishableKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
});
if (DEPLOYMENT_PROBLEM) console.error(`[deployment] refusing to start: ${DEPLOYMENT_PROBLEM}`);

export default function RootLayout() {
  return (
    <><WebAlertHost /><DeploymentGate problem={DEPLOYMENT_PROBLEM}>
      <RootLayoutApp />
    </DeploymentGate><SpaceKeyOnWeb /></>
  );
}

// Telegraph §6.3 (census-telegraph T62): the root-level thread-video presenter,
// mounted beside CallSurface above. Imported at the foot so no cited line moves.
import { CompactPlaybackHost } from '../src/features/telegraph/media/CompactPlaybackHost';

// Inside both gates, alongside the stack. A gate remount retries only a
// pending request. Leaving a presented form still retires its grant.
function RecoveryNavigation({ request }: { request: number }) {
  const { userId, loading, accountStatusLoaded } = useSession();
  const navigation = useRootNavigationState();
  const path = usePathname();
  useEffect(() => {
    if (!request || loading || !accountStatusLoaded || !navigation?.key) return;
    if (presentRecovery(userId) && path !== '/update-password') {
      router.replace('/(auth)/update-password');
    }
  }, [request, loading, accountStatusLoaded, navigation?.key, userId, path]);
  return null;
}

// In a browser Alert.alert does nothing by itself (src/lib/webAlert.ts), so every question in the
// app, "I need help" and block among them, was silent there. This puts a dialog in its place;
// RootLayout above draws it outside every gate. On a phone both do nothing. At the foot, as above.
import { installWebAlert } from '../src/lib/webAlert';
import { WebAlertHost } from '../src/components/WebAlertHost';
installWebAlert();
// Android's own dialog shows only three buttons of a question (src/lib/androidAlert.ts). Elsewhere this does nothing.
import { installAndroidAlert } from '../src/lib/androidAlert';
installAndroidAlert();
import { answerSpaceOnWeb } from '../src/lib/spaceKeyOnWeb.ts';
/** In a browser a switch, a radio, a checkbox, a tab and a menu item answer the space bar too, on every page. */
function SpaceKeyOnWeb() {
  useEffect(() => (Platform.OS === 'web' ? answerSpaceOnWeb() : undefined), []);
  return null;
}
