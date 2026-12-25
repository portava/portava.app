import React, { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useMediaSurfaceActivity } from "../../hooks/useMediaSurfaceActivity.ts";
import { watchRoamRecovery } from "../../services/roamRecovery.ts"; import { errorCopy } from "../../lib/errorCopy.ts";
import {
  RoamResultUnknown,
  actOnOuting,
  myRoamWithdrawals,
  tripPartyAction,
  type RoamWithdrawal,
} from "../../services/roamOutings.ts"; import { receiptMessage } from "./receiptWords.ts";
import { dayTime } from "../../lib/dateTime/dayTime.ts";
import { SmallButton } from "../../components/ui/SmallButton.tsx";
import { space } from "../../theme/tokens.ts"; import { tr, joinSentences } from '../../i18n/index.ts';

const outcomes: Record<string, string> = {
  withdrawn: tr('gems.yourRequestWasWithdrawn'),
  ended: tr('gems.theOutingHasEndedThereNothingLeft'),
  no_active_request: tr('gems.thisRequestAlreadyClosed'),
  request_changed: tr('gems.thisRequestChangedNothingWithdrawn'),
};
/** The viewer's request on the open outing. `lapsed`: its places were already released after a hold. */
export type OwnRequest = RoamWithdrawal & { lapsed?: boolean };

// What withdrawing does, true for every item of that kind. An approval can
// belong to a draft, a pending, an approved or a checked-in party.
const effects = {
  request: tr('gems.withdrawingRequestGivesUpPlaces'),
  lapsed: tr('gems.thePlacesRequestAlreadyReleasedWithdrawing'),
  consent:
    tr('gems.withdrawingApprovalFreesOncePlacesApproved'),
};
const same = (a: RoamWithdrawal, b?: RoamWithdrawal | null) =>
  a.kind === b?.kind && a.id === b.id;

// Outings the other screens can no longer show (a block, a hidden post, a
// changed trip). The person can still take back their own part. The wording is
// the same for every cause, so it does not reveal a block. `own` is the request
// on the outing that is open on this screen, which that list leaves out.
export function WithdrawableRoam({ own }: { own?: OwnRequest | null }) {
  const [items, setItems] = useState<RoamWithdrawal[]>([]),
    [failed, setFailed] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [unsure, setUnsure] = useState<RoamWithdrawal | null>(null);
  const alive = useRef(true),
    pending = useRef(false),
    version = useRef(0);
  // Access can change on another screen, so check again on return. The last
  // result does not outlive the visit.
  const { active } = useMediaSurfaceActivity(() => {
    setMessage("");
    setUnsure(null);
  });
  const load = useCallback(async () => {
    const turn = ++version.current;
    try {
      const next = await myRoamWithdrawals();
      if (!alive.current || version.current !== turn) return;
      setItems(next.items);
      setFailed(false);
      return next.items;
    } catch {
      if (alive.current && version.current === turn) setFailed(true);
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    const stop = watchRoamRecovery(() => {
      // A lost request was just checked in the list of interrupted requests.
      setUnsure((item) => (item?.kind === "request" ? null : item));
      void load();
    });
    return () => {
      alive.current = false;
      stop();
    };
  }, [load]);
  useEffect(() => {
    if (active) void load();
  }, [active, load]);
  // One action at a time, also for two taps before the buttons are disabled.
  async function run(work: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    setUnsure(null);
    try {
      await work();
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function withdraw(item: RoamWithdrawal) {
    try {
      let outcome = tr('gems.yourApprovalWasWithdrawn');
      if (item.kind === "consent") {
        await tripPartyAction(item.id, { action: "revoke" });
      } else {
        const receipt = await actOnOuting(
          { id: item.outing, checkpoint: item.checkpoint },
          { action: "withdraw", requestId: item.id },
        );
        outcome =
          outcomes[receipt.outcome] ?? receiptMessage[receipt.outcome] ?? tr('gems.recordedResult');
      }
      if (alive.current) setMessage(outcome);
    } catch (err) {
      if (!alive.current) return;
      if (err instanceof RoamResultUnknown) setUnsure(item);
      else
        setMessage(
          errorCopy(err, tr('gems.checkAgainBeforeRetrying')),
        );
    } finally {
      if (alive.current) await load();
    }
  }
  // Only for an approval. A request whose answer was lost has its own check,
  // "Check interrupted request", which reads the recorded result.
  async function check(item: RoamWithdrawal) {
    const listed = await load();
    if (!alive.current) return;
    if (!listed) setUnsure(item);
    else
      setMessage(
        listed.some((other) => same(other, item))
          ? tr('gems.yourApprovalStillPlaceCanWithdraw')
          : tr('gems.yourApprovalNoLongerListedHereIf'),
      );
  }
  const hidden = items.filter((item) => !same(item, own));
  if (!own && !hidden.length && !failed && !message && !unsure) return null;
  const button = (item: RoamWithdrawal) => {
    const when = dayTime(item.startsAt);
    return (
      <SmallButton
        key={item.kind + item.id}
        label={
          item.kind === "consent"
            ? tr('gems.withdrawMyApproval', { when })
            : tr('gems.withdrawThisRequest', { when })
        }
        disabled={busy}
        onPress={() => void run(() => withdraw(item))}
      />
    );
  };
  const shown = new Set([
    ...(own ? [own.lapsed ? ("lapsed" as const) : own.kind] : []),
    ...hidden.map((item) => item.kind),
  ]);
  return (
    <View style={{ gap: space.sm }}>
      {own && button(own)}
      {/* The outing itself can still be open: sometimes only the trip changed. */}
      {hidden.length > 0 && <Text>{tr('gems.youCanWithdrawFromThese')}</Text>}
      {hidden.map(button)}
      {shown.size > 0 && (
        <Text>
          {joinSentences(...[...shown].map((kind) => effects[kind]), tr('gems.thisDoesNotConfirmRefundCancelledPayment'))
}
        </Text>
      )}
      {failed && unsure?.kind !== "consent" && (
        <SmallButton
          label={tr('gems.checkRequestsICanWithdraw')}
          disabled={busy}
          onPress={() =>
            void run(async () => {
              await load();
            })
          }
        />
      )}
      {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
      {!!unsure && (
        <Text accessibilityLiveRegion="polite">
          {tr('gems.theAnswerLostSoWeDoNot')
}
        </Text>
      )}
      {unsure?.kind === "consent" && (
        <SmallButton
          label={tr('gems.checkIfMyApprovalWithdrawn')}
          disabled={busy}
          onPress={() => void run(() => check(unsure))}
        />
      )}
    </View>
  );
}
