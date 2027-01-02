import { useLayoutEffect } from 'react';
import { AppState } from 'react-native';
import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest, messagingOwnerToken } from '../../services/messagingOwnerRequest.ts';
import { ownedApiEndpoint } from '../../services/ownedApiRequest.ts';
import { DEFAULT_PASSPORT_TELEMETRY_PATH } from './passportTelemetryTransport.ts';
import { installPassportTelemetry } from './installPassportTelemetry.ts';

// Each installation belongs to one observed session and privacy scope.
// Anonymous events must never wait for the next signed-in viewer.
export function PassportTelemetrySetup() {
  const scope = usePrivateSurfaceKey();
  useLayoutEffect(() => {
    const owner = captureMessagingOwnerRequest();
    if (!owner) return;
    let baseUrl: string;
    try { baseUrl = ownedApiEndpoint(DEFAULT_PASSPORT_TELEMETRY_PATH).origin; }
    catch { return; }
    const handle = installPassportTelemetry({
      baseUrl,
      isCurrent: owner.isCurrent,
      getToken: async () => {
        // Use a short-lived request for each attempt. A transient refresh
        // failure invalidates that attempt without retiring a valid queue.
        const request = captureMessagingOwnerRequest();
        return request && owner.isCurrent() ? messagingOwnerToken(request) : null;
      },
      appState: AppState,
    });
    return () => handle.dispose();
  }, [scope]);
  return null;
}
