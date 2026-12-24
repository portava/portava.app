import { useCallback, useLayoutEffect, useRef, useState } from 'react'; import { errorCopy, UNCONFIRMED_CHANGE } from '../../lib/errorCopy.ts';
import type { MemoryDetailAccess } from '../../services/memoryOwnerRequest.ts';
import type { SharedResult } from '../../services/memorySharedExperiences.ts'; import { tr } from '../../i18n/index.ts';

/** A native confirmation may outlive the prompt, its screen, or its login.
 * Only a current, acknowledged decision can change the notice. Refresh even
 * after a lost reply, as the server may already have applied the decision. */
export function useSharedDecision(access: MemoryDetailAccess, refresh: () => Promise<void>) {
  const live = useRef(false);
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  useLayoutEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  const run = useCallback(async (work: () => Promise<SharedResult<object>>, done: string) => {
    const current = () => live.current && access.isCurrent();
    if (inFlight.current || !current()) return;
    inFlight.current = true;
    setPending(true);
    setNotice(null);
    try {
      const reply = await work();
      if (!current()) return;
      setNotice(!reply.ok ? errorCopy(reply.message, tr('meetups.yourAnswerNotSavedPleaseTryAgain'), UNCONFIRMED_CHANGE)
        : 'outcome' in reply && reply.outcome === 'already_member' ? tr('memories.alreadyRememberingThisTogether')
          : 'outcome' in reply && reply.outcome === 'already_invited' ? tr('memories.anInvitationAlreadyPending') : done);
      await refresh();
    } finally {
      inFlight.current = false;
      if (current()) setPending(false);
    }
  }, [access, refresh]);
  return { run, pending, notice };
}
