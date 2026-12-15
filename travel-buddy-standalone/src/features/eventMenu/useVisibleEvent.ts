import { useContext, useEffect, useRef, useState } from 'react';
import { AppState, type View } from 'react-native';
import { useScreenFocused } from '../../hooks/useScreenFocused.ts';
import { EventViewportContext } from './EventMenuScrollView.tsx';
import { observeEventCard } from './observeEventCard.ts';
import { recordCardEvidence } from '../../services/eventMenuEvidence.ts';

// Observe the native host element so nested scroll clips are included. Neither
// mounting a row nor tapping it is a substitute for a viewport observation.
const publishEvent=(id:string,response:string)=>recordCardEvidence(id,response,'visible_impression');
export function useVisibleEvent(id: string, response?: string, publishEvidence:(id:string,response:string)=>Promise<unknown>=publishEvent) {
  const scrollHosts = useContext(EventViewportContext);
  const ref = useRef<View>(null);
  const focused = useScreenFocused();
  const [active, setActive] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setActive(state === 'active'));
    setActive(AppState.currentState === 'active');
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!focused || !active || !response || !ref.current) return;
    const element = ref.current;
    let current = true,
      pending = false,
      visible = false,
      attempts = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stop = () => {};
    const publish = () => {
      if (
        !current ||
        !visible ||
        pending ||
        retry ||
        attempts >= 3 ||
        AppState.currentState !== 'active' ||
        (typeof document !== 'undefined' && document.visibilityState === 'hidden')
      )
        return;
      pending = true;
      attempts++;
      void publishEvidence(id,response)
        .then(() => {
          current = false;
          stop();
        })
        .catch(() => {
          if (current && visible && attempts < 3)
            retry = setTimeout(() => {
              retry = undefined;
              publish();
            }, 1000 * attempts);
        })
        .finally(() => {
          pending = false;
        });
    };
    stop = observeEventCard(element as unknown as Element, (isVisible) => {
      visible = isVisible;
      if (visible) publish();
    }, scrollHosts);
    return () => {
      current = false;
      clearTimeout(retry);
      stop();
    };
  }, [id, response, active, focused, scrollHosts,publishEvidence]);
  return ref;
}
