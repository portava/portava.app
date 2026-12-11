import React, { useEffect, useRef, useState } from "react";
import { Button, Text, View } from "react-native";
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
export function InterruptedRoamActions() {
  const { userId } = useSession();
  return userId ? <Recovery key={userId} viewer={userId} /> : null;
}
function Recovery({ viewer }: { viewer: string }) {
  const [ids, setIds] = useState<string[]>([]),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const [submissions, setSubmissions] = useState<RoamSubmission[]>([]);
  const alive = useRef(true);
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
    setBusy(true);
    try {
      const { receipt, current } = await resolveRoamAction(viewer, id);
      const result =
        receipt.outcome === "closed_without_effect"
          ? "The interrupted action had no effect."
          : `Recorded result: ${receipt.outcome}.`;
      const state = current.mine
        ? `Your party of ${current.mine.party} is ${current.mine.state}.`
        : `Current meeting revision ${current.checkpoint}. ${current.active ? "Outing active." : "Outing ended."}`;
      if (alive.current) setMessage(`${current.meeting}. ${result} ${state}`);
    } catch {
      if (alive.current)
        setMessage(
          "The result is still unavailable. Recheck when connected with access to this outing.",
        );
    } finally {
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
          <Button
            title="Retry the original submission"
            disabled={busy}
            onPress={() => {
              setBusy(true);
              void retryRoamSubmission(viewer, s)
                .then((r) => {
                  if (alive.current) setMessage(r.outcome);
                })
                .catch((e) => {
                  if (alive.current) setMessage(String(e.message));
                })
                .finally(() => {
                  if (alive.current) setBusy(false);
                });
            }}
          />
          <Button
            title="Forget local retry"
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
        <Button
          key={id}
          title={`Check interrupted request · ${id.slice(0, 8)}`}
          disabled={busy}
          onPress={() => void check(id)}
        />
      ))}
      {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    </View>
  );
}
