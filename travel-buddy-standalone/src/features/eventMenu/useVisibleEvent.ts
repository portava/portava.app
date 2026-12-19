import { useContext, useEffect, useMemo, useRef } from 'react';
import { AppState, type View } from 'react-native';
import { useMediaSurfaceActivity } from '../../hooks/useMediaSurfaceActivity.ts';
import { EventViewportContext } from './EventMenuScrollView.tsx';
import { observeEventCard } from './observeEventCard.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { recordCardEvidence } from '../../services/eventMenuEvidence.ts';

// Observe the native host element so nested scroll clips are included. Neither
// mounting a row nor tapping it is a substitute for a viewport observation.
export function useVisibleEvent(id: string, response?: string, publishEvidence?: (id: string, response: string) => Promise<unknown>) {
  // Bind the menu response before any delayed observation. Focus changes and
  // retries must not acquire another login. Feed cards supply their own binding.
  const publish = useMemo(() => {
    if (publishEvidence) return publishEvidence;
    if (!response) return;
    const owner = captureMessagingOwnerRequest();
    if (owner) return () => recordCardEvidence(id, response, 'visible_impression', owner);
  }, [id, response, publishEvidence]);
  const scrollHosts = useContext(EventViewportContext);
  const ref = useRef<View>(null);
  const { active, isCurrent } = useMediaSurfaceActivity(() => {}, { requireActive: true });
  useEffect(() => {
    if (!publish || !scrollHosts || !active || !isCurrent() || !response || !ref.current) return;
    const element = ref.current;
    let current = true;
    let attempts = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stop = () => {};
    const observe = () => {
      if (!current || !isCurrent()) return;
      let submitted = false;
      stop = observeEventCard(element as unknown as Element, visible => {
        if (!visible || submitted || !current || !isCurrent() || ref.current !== element ||
            AppState.currentState !== 'active' ||
            (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
        submitted = true;
        attempts++;
        void publish(id, response).then(() => {
          current = false;
          stop();
        }, () => {
          stop();
          // A lost acknowledgement never proves the row is still in view.
          // Re-observe after backoff, even when no more layout callbacks arrive.
          if (current && attempts < 3) retry = setTimeout(observe, 1000 * attempts);
        });
      }, scrollHosts);
    };
    observe();
    return () => {
      current = false;
      clearTimeout(retry);
      stop();
    };
  }, [id, response, active, isCurrent, scrollHosts, publish]);
  return ref;
}
