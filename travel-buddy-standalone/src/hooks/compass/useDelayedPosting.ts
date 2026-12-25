/**
 * "Use delayed posting by default", for a composer that has to say what will
 * happen. 'unread' is not 'off': such a composer waits too, and says why.
 */
import { useEffect, useState } from 'react';
import { fetchCompassPreferences } from '../../services/compass.ts';
import { captureMessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';

export type DelayedPosting = 'reading' | 'on' | 'off' | 'unread';

export function useDelayedPosting(active = true): DelayedPosting {
  const [answer, setAnswer] = useState<DelayedPosting>('reading');
  useEffect(() => {
    if (!active) return;
    let live = true;
    const owner = captureMessagingOwnerRequest();
    void (owner ? fetchCompassPreferences(owner) : Promise.resolve(null)).catch(() => null).then((r) => {
      if (live) setAnswer(!r?.ok || !r.data ? 'unread' : r.data.delayed_post_default === true ? 'on' : 'off');
    });
    return () => { live = false; };
  }, [active]);
  return answer;
}
