import React, { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useSession } from "../../context/SessionContext.tsx";
import {
  pendingSubmissions,
  forgetSubmission,
  type RoamSubmission,
  pendingRoamOutings,
  watchRoamRecovery,
} from "../../services/roamRecovery.ts";
import {
  retryRoamSubmission,
  resolveRoamAction,
} from "../../services/roamOutings.ts";
import { partyState } from "./HoldNotice.tsx"; import { receiptMessage } from "./receiptWords.ts";
import { WithdrawableRoam, type OwnRequest } from "./WithdrawableRoam.tsx"; import { errorCopy } from "../../lib/errorCopy.ts";
import { SmallButton } from "../../components/ui/SmallButton.tsx";
/** `own` is the viewer's request on the outing this screen shows, if any. */
export function InterruptedRoamActions({ own }: { own?: OwnRequest | null }) {
  const { userId } = useSession();
  return userId ? (
    <React.Fragment key={userId}>
      <Recovery viewer={userId} />
      <WithdrawableRoam own={own} />
    </React.Fragment>
  ) : null;
}
function Recovery({ viewer }: { viewer: string }) {
  const [ids, setIds] = useState<string[]>([]),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const [submissions, setSubmissions] = useState<RoamSubmission[]>([]);
  const alive = useRef(true),
    checking = useRef(false);
  useEffect(() => {
    alive.current = true;
    let version = 0;
    const load = async () => {
      const turn = ++version;
      try {
        const [items, sub] = await Promise.all([
          pendingRoamOutings(viewer),
          pendingSubmissions(viewer),
        ]);
        if (alive.current && version === turn) setSubmissions(sub);
        if (alive.current && version === turn) setIds(items);
      } catch {
        if (alive.current && version === turn) setIds([]);
      }
    };
    const stop = watchRoamRecovery(load);
    void load();
    return () => {
      alive.current = false;
      stop();
    };
  }, [viewer]);
  async function check(id: string) {
    if (checking.current) return;
    checking.current = true;
    setBusy(true);
    try {
      const { receipt, current } = await resolveRoamAction(viewer, id);
      const result =
        receipt.outcome === "closed_without_effect"
          ? "The interrupted action had no effect."
          : receiptMessage[receipt.outcome] ?? "The result was recorded.";
      if (!current) {
        if (alive.current)
          setMessage(`${result} This outing is no longer open to you.`);
        return;
      }
      const state = current.mine
        ? `Your party of ${current.mine.party} is ${partyState(current.mine)}.`
        : `Current meeting revision ${current.checkpoint}. ${current.active ? "Outing active." : "Outing ended."}`;
      if (alive.current) setMessage(`${current.meeting}. ${result} ${state}`);
    } catch {
      if (alive.current)
        setMessage(
          "The result is still unavailable. Recheck when connected with access to this outing.",
        );
    } finally {
      checking.current = false;
      if (alive.current) setBusy(false);
    }
  }
  if (!ids.length && !submissions.length && !message) return null;
  return (
    <View>
      {submissions.map((s) => (
        <View key={s.kind + s.parent}>
          <Text>
            {s.kind === "publish"
              ? "Live Plan publication"
              : s.kind === "schedule"
                ? "Scheduled outing"
                : "Media contribution"}{" "}
            · {String(s.body.meeting ?? s.body.audience ?? "")} ·{" "}
            {String(s.body.startsAt ?? s.body.asset ?? s.body.path ?? "")}
          </Text>
          <SmallButton
            label="Retry the original submission"
            disabled={busy}
            onPress={() => {
              setBusy(true);
              void retryRoamSubmission(viewer, s)
                .then((r) => {
                  if (alive.current) setMessage(receiptMessage[r.outcome] ?? "It was sent and recorded.");
                })
                .catch((e) => {
                  if (alive.current) setMessage(errorCopy(e, "The result is still unavailable. Try again when connected."));
                })
                .finally(() => {
                  if (alive.current) setBusy(false);
                });
            }}
          />
          <SmallButton
            label="Forget local retry"
            disabled={busy}
            onPress={() => {
              void forgetSubmission(viewer, s).catch(() =>
                setMessage("Could not clear this retry."),
              );
            }}
          />
        </View>
      ))}
      {ids.map((id) => (
        <SmallButton
          key={id}
          label={`Check interrupted request · ${id.slice(0, 8)}`}
          disabled={busy}
          onPress={() => void check(id)}
        />
      ))}
      {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    </View>
  );
}
