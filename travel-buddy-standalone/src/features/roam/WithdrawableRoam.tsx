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
import { RoamButton, roam } from "./roamLook.tsx";

const outcomes: Record<string, string> = {
  withdrawn: "Your request was withdrawn.",
  ended: "The outing has ended. There was nothing left to withdraw.",
  no_active_request: "This request was already closed.",
  request_changed: "This request changed. Nothing was withdrawn.",
};
/** The viewer's request on the open outing. `lapsed`: its places were already released after a hold. */
export type OwnRequest = RoamWithdrawal & { lapsed?: boolean };

// What withdrawing does, true for every item of that kind. An approval can
// belong to a draft, a pending, an approved or a checked-in party.
const effects = {
  request: "Withdrawing a request gives up its places.",
  lapsed: "The places of this request are already released. Withdrawing closes it.",
  consent:
    "Withdrawing your approval frees you at once. Places that are approved and not checked in yet are then held for a short time, and released unless everyone approves again.",
};
const same = (a: RoamWithdrawal, b?: RoamWithdrawal | null) =>
  a.kind === b?.kind && a.id === b.id;

// Outings the other screens can no longer show (a block, a hidden post, a
// changed trip). The person can still take back their own part. The wording is
// the same for every cause, so it does not reveal a block. `own` is the request
// on the outing that is open on this screen, which that list leaves out.
// `onRead` hears every answer about that list, null when it could not be read. While it is `arriving`, a press withdraws nothing.
export function WithdrawableRoam({ own, onRead, arriving }: { own?: OwnRequest | null; onRead?: (items: RoamWithdrawal[] | null) => void; arriving?: () => boolean }) {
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
      onRead?.(next.items);
      return next.items;
    } catch {
      if (!alive.current || version.current !== turn) return;
      setFailed(true);
      onRead?.(null);
    }
  }, [onRead]);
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
      let outcome = "Your approval was withdrawn.";
      if (item.kind === "consent") {
        await tripPartyAction(item.id, { action: "revoke" });
      } else {
        const receipt = await actOnOuting(
          { id: item.outing, checkpoint: item.checkpoint },
          { action: "withdraw", requestId: item.id },
        );
        outcome =
          outcomes[receipt.outcome] ?? receiptMessage[receipt.outcome] ?? "The answer was recorded. What is still listed here can still be withdrawn.";
      }
      if (alive.current) setMessage(outcome);
    } catch (err) {
      if (!alive.current) return;
      if (err instanceof RoamResultUnknown) setUnsure(item);
      else
        setMessage(
          errorCopy(err, "We could not confirm this. Check where it stands before you try again."),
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
          ? "Your approval is still in place. You can withdraw it."
          : "Your approval is no longer listed here. If the outing is open to you again, check it in your trip.",
      );
  }
  const hidden = items.filter((item) => !same(item, own));
  if (!own && !hidden.length && !failed && !message && !unsure) return null;
  const button = (item: RoamWithdrawal) => {
    const when = dayTime(item.startsAt);
    return (
      <RoamButton
        tone="paper"
        wide
        key={item.kind + item.id}
        label={
          item.kind === "consent"
            ? `Withdraw my approval · ${when}`
            : `Withdraw this request · ${when}`
        }
        disabled={busy}
        run={() => { if (!arriving?.()) void run(() => withdraw(item)); }}
      />
    );
  };
  const shown = new Set([
    ...(own ? [own.lapsed ? ("lapsed" as const) : own.kind] : []),
    ...hidden.map((item) => item.kind),
  ]);
  return (
    <View style={roam.panel}>
      {own && button(own)}
      {/* The outing itself can still be open: sometimes only the trip changed. */}
      {hidden.length > 0 && <Text style={roam.title}>You can withdraw from these.</Text>}
      {hidden.map(button)}
      {shown.size > 0 && (
        <Text style={roam.quiet}>
          {[...shown].map((kind) => effects[kind]).join(" ")} This does not
          confirm a refund or a cancelled payment.
        </Text>
      )}
      {failed && unsure?.kind !== "consent" && (
        <RoamButton
          tone="paper"
          wide
          label="Check for requests I can withdraw"
          disabled={busy}
          run={() =>
            void run(async () => {
              await load();
            })
          }
        />
      )}
      {!!message && <Text style={roam.strong} accessibilityLiveRegion="polite">{message}</Text>}
      {!!unsure && (
        <Text style={roam.strong} accessibilityLiveRegion="polite">
          The answer was lost, so we do not know if this was withdrawn. Check
          before trying again.
        </Text>
      )}
      {unsure?.kind === "consent" && (
        <RoamButton
          tone="paper"
          wide
          label="Check if my approval was withdrawn"
          disabled={busy}
          run={() => void run(() => check(unsure))}
        />
      )}
    </View>
  );
}
