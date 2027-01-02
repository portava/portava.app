import React, { useCallback, useEffect, useRef, useState } from "react";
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
import { partyWords } from "./HoldNotice.tsx"; import { receiptMessage } from "./receiptWords.ts";
import { WithdrawableRoam, type OwnRequest } from "./WithdrawableRoam.tsx"; import { errorCopy } from "../../lib/errorCopy.ts";
import { RoamButton, RoamNotice, roam } from "./roamLook.tsx";
import { lostSubmission } from "./lostSubmission.ts";
import { fromBefore, outingKey, stillStanding, submissionKey } from "./openRequestPlace.ts";
/** `own` is the viewer's request on the outing this screen shows, if any. */
/** `onAnswer`: a check or a retry got its answer. What the page itself still says about that step is then outdated. */
export function InterruptedRoamActions({ own, onAnswer }: { own?: OwnRequest | null; onAnswer?: () => void }) {
  const { userId } = useSession();
  return userId ? (
    <React.Fragment key={userId}>
      <Recovery viewer={userId} onAnswer={onAnswer} />
      <WithdrawableRoam own={own} />
    </React.Fragment>
  ) : null;
}
/** What was sent from this device and got no answer. `before`: the ones that stand above the search of Live Plans. */
export interface LostAnswers {
  ids: string[]; submissions: RoamSubmission[]; before: string[] | null;
  /** A check of `key` begins. Call what comes back when it ends, and say whether there was an answer. */
  hold: (key: string) => (answered: boolean) => void;
}
const never = () => false;
/** `opening`: whether the page may still put something above what is there (openRequestPlace.ts). */
export function useLostAnswers(viewer: string, opening: () => boolean = never): LostAnswers {
  const [lost, setLost] = useState<Omit<LostAnswers, "hold">>({ ids: [], submissions: [], before: null });
  const held = useRef(new Set<string>()), read = useRef<() => void>(() => {});
  useEffect(() => {
    let alive = true,
      version = 0;
    const load = async () => {
      const turn = ++version;
      try {
        const [ids, submissions] = await Promise.all([
          pendingRoamOutings(viewer),
          pendingSubmissions(viewer),
        ]);
        if (!alive || version !== turn) return;
        const checked = new Set(held.current),
          open = [...ids.map(outingKey), ...submissions.map(submissionKey), ...checked],
          first = opening();
        setLost((last) => ({
          ids: stillStanding(last.ids, ids, checked, outingKey),
          submissions: stillStanding(last.submissions, submissions, checked, submissionKey),
          before: fromBefore(last.before, open, first),
        }));
      } catch {
        // That the device cannot be read is no answer: what stands on the page stays there.
      }
    };
    const stop = watchRoamRecovery(load);
    read.current = () => void load();
    void load();
    return () => {
      alive = false;
      read.current = () => {};
      stop();
    };
  }, [viewer, opening]);
  const hold = useCallback((key: string) => {
    held.current.add(key);
    return (answered: boolean) => {
      held.current.delete(key);
      if (answered)
        setLost((last) => ({
          ids: last.ids.filter((id) => outingKey(id) !== key),
          submissions: last.submissions.filter((sent) => submissionKey(sent) !== key),
          before: last.before && last.before.filter((one) => one !== key),
        }));
      read.current(); // it can also have been answered elsewhere
    };
  }, []);
  return { ...lost, hold };
}
function Recovery({ viewer, onAnswer }: { viewer: string; onAnswer?: () => void }) {
  const { ids, submissions, hold } = useLostAnswers(viewer);
  return <LostRequests viewer={viewer} ids={ids} submissions={submissions} all={ids} hold={hold} onAnswer={onAnswer} />;
}
/** `all`: the outings with a lost answer on the whole page, whose checks are counted through when there are several. */
export function LostRequests({ viewer, ids, submissions, all, hold, onAnswer }: {
  viewer: string; ids: string[]; submissions: RoamSubmission[]; all: string[]; hold: LostAnswers["hold"]; onAnswer?: () => void;
}) {
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const alive = useRef(true),
    checking = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, [viewer]);
  async function check(id: string) {
    if (checking.current) return;
    checking.current = true;
    setBusy(true);
    const ended = hold(outingKey(id));
    try {
      const { receipt, current } = await resolveRoamAction(viewer, id);
      ended(true);
      if (alive.current) onAnswer?.();
      const result =
        receipt.outcome === "closed_without_effect"
          ? "It did not go through, and nothing was changed."
          : receiptMessage[receipt.outcome] ?? "The answer was recorded.";
      if (!current) {
        if (alive.current)
          setMessage(`${result} This outing is no longer open to you.`);
        return;
      }
      const state = current.mine
        ? `Your party of ${current.mine.party} is ${partyWords(current.mine)}.`
        : current.active ? "The outing still takes place." : "The outing has ended.";
      if (alive.current) setMessage(`${current.meeting}. ${result} ${state}`);
    } catch {
      ended(false);
      if (alive.current)
        setMessage(
          "There is still no answer. Check again when you are online and can open this outing.",
        );
    } finally {
      checking.current = false;
      if (alive.current) setBusy(false);
    }
  }
  if (!ids.length && !submissions.length && !message) return null;
  return (
    <RoamNotice>
      {submissions.map((s) => (
        <View key={s.kind + s.parent} style={{ gap: 10 }}>
          <Text style={roam.title}>{lostSubmission(s)}</Text>
          <Text style={roam.text}>It is not confirmed that this went through.</Text>
          <RoamButton
            tone="ink"
            label="Send it again"
            spoken={lostSubmission(s)}
            disabled={busy}
            run={() => {
              setBusy(true);
              const ended = hold(submissionKey(s));
              void retryRoamSubmission(viewer, s)
                .then((r) => {
                  ended(true);
                  if (!alive.current) return;
                  onAnswer?.();
                  setMessage(receiptMessage[r.outcome] ?? "It was sent and recorded.");
                })
                .catch((e) => {
                  ended(false);
                  if (alive.current) setMessage(errorCopy(e, "There is still no answer. Try again when you are online."));
                })
                .finally(() => {
                  if (alive.current) setBusy(false);
                });
            }}
          />
          <RoamButton
            tone="paper"
            label="Forget it on this device"
            spoken={lostSubmission(s)}
            disabled={busy}
            run={() => {
              void forgetSubmission(viewer, s).catch(() =>
                setMessage("It is still kept on this device. Please try again."),
              );
            }}
          />
        </View>
      ))}
      {ids.length > 0 && (
        <Text style={roam.strong}>
          {ids.length > 1 ? "We got no answer to some of what you sent, so we do not know if it went through. Check each one." : "We got no answer to something you sent, so we do not know if it went through. Check how it went."}
        </Text>
      )}
      {ids.map((id) => (
        <RoamButton
          key={id}
          tone="ink"
          label={"Check interrupted request" + (all.length > 1 ? ` ${all.indexOf(id) + 1}` : "")}
          disabled={busy}
          run={() => void check(id)}
        />
      ))}
      {!!message && <Text style={roam.strong} accessibilityLiveRegion="polite">{message}</Text>}
    </RoamNotice>
  );
}
