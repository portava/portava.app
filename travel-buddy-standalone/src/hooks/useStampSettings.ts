import { useLayoutEffect, useMemo, useState } from 'react';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import {
  getStampById, updateStampVisibility, toggleDisplayOnPassport,
  type PassportStampNew, type NewStampVisibility,
} from '../services/stamps.ts'; import { tr } from '../i18n/index.ts';

type Change = { key: 'visibility'; value: NewStampVisibility } | { key: 'displayOnPassport'; value: boolean };

/** Both detail surfaces must wait for an exact receipt or a fresh owner read.
 * A missing acknowledgement can be checked again without repeating the PATCH. */
export function useStampSettings(
  stamp: PassportStampNew | null, isOwner: boolean, onUpdated?: (stamp: PassportStampNew) => void,
) {
  const id = stamp?.id;
  const scope = useMemo(() => ({
    owner: isOwner && id ? captureMessagingOwnerRequest() : null,
    active: true, busy: false,
  }), [id, isOwner]);
  useLayoutEffect(() => {
    scope.active = true;
    return () => { scope.active = false; };
  }, [scope]);
  const [state, setState] = useState<{
    scope: typeof scope; pending?: Change; uncertain?: Change; notice?: string;
  }>();
  const shown = state?.scope === scope ? state : undefined;

  async function apply(change: Change, readOnly: boolean) {
    if (!stamp || !isOwner || stamp.isRevoked || !scope.active || scope.busy) return;
    const owner = scope.owner;
    if (!owner?.isCurrent()) {
      setState({ scope, uncertain: change, notice: tr('stamps.signAgainCheckStamp') });
      return;
    }
    const isCurrent = () => scope.active && owner.isCurrent();
    const context = { owner, isCurrent };
    scope.busy = true;
    setState({ scope, pending: change });
    try {
      if (!readOnly) {
        const result = change.key === 'visibility'
          ? await updateStampVisibility(stamp.id, change.value, context)
          : await toggleDisplayOnPassport(stamp.id, change.value, context);
        if (!isCurrent()) return;
        if (result.ok) {
          onUpdated?.({ ...stamp, [change.key]: change.value });
          setState(undefined);
          return;
        }
      }
      const check = await getStampById(stamp.id, context);
      if (!isCurrent()) return;
      if (!check.ok || !check.data.isOwner) {
        setState({ scope, uncertain: change, notice: tr('stamps.couldNotVerifyStampSettings') });
        return;
      }
      const verified = check.data.stamp;
      onUpdated?.(verified);
      setState(verified[change.key] === change.value ? undefined : {
        scope, notice: tr('stamps.couldNotConfirmChangeShowingCurrent'),
      });
    } finally {
      scope.busy = false;
    }
  }

  const uncertain = shown?.uncertain;
  return {
    pending: shown?.pending,
    notice: shown?.notice,
    locked: !!(shown?.pending || uncertain),
    change: (next: Change) => uncertain ? Promise.resolve() : apply(next, false),
    retry: uncertain ? () => apply(uncertain, true) : undefined,
  };
}
