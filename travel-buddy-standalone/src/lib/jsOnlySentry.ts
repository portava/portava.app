import { NativeModules, TurboModuleRegistry, type TurboModule } from 'react-native';
import { redactCrashBreadcrumb } from './crashInputPrivacy.ts';

type Breadcrumb = import('@sentry/react-native').Breadcrumb;
type Event = import('@sentry/react-native').Event;
interface SentryModule extends TurboModule {
  fetchNativeRelease(): Promise<{ id: string; version: string; build: string }>;
}

/**
 * Name the installed build as the source map upload does: id@version+build,
 * with the build as dist. The SDK's own lookup refuses while native is off.
 * This call only reads the app's version. It does not start the native SDK.
 */
async function nameInstalledBuild(event: Event): Promise<Event> {
  try {
    const sentry = TurboModuleRegistry.get<SentryModule>('RNSentry') ?? (NativeModules.RNSentry as SentryModule | undefined);
    const app = await sentry?.fetchNativeRelease();
    if (app) {
      event.release = `${app.id}@${app.version}+${app.build}`;
      event.dist = `${app.build}`;
    }
  } catch { /* A report without a version is still useful. */ }
  return event;
}

/**
 * Sentry.init options that keep collection in JavaScript.
 *
 * The SDK starts its iOS and Android side without beforeSend, beforeBreadcrumb
 * or beforeSendTransaction, so native crashes and native HTTP breadcrumbs
 * (which hold request addresses) would be sent unredacted. Android offers no
 * option to turn those breadcrumbs off. Keep native off unless equivalent
 * native filters are installed on both platforms.
 */
export const jsOnlySentry = {
  enableNative: false,
  integrations: [{ name: 'InstalledBuild', processEvent: nameInstalledBuild }],
  beforeBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
    // Reports now leave by XHR. Do not record each upload as app activity.
    if (/[?&]sentry_key=/.test(String(breadcrumb.data?.url))) return null;
    return redactCrashBreadcrumb(breadcrumb);
  },
};
