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
import { SmallButton } from "../../components/ui/SmallButton.tsx"; import { formatStoredInstant, tr, joinSentences } from '../../i18n/index.ts'; import { audienceWord } from './roamWords.ts';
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
          ? tr('gems.theInterruptedActionHadNoEffect')
          : receiptMessage[receipt.outcome] ?? tr('gems.recordedResult');
      if (!current) {
        if (alive.current)
          setMessage(joinSentences(result, tr('gems.thisOutingNoLongerOpen')));
        return;
      }
      const state = current.mine
        ? tr('gems.yourPartyOfIs', { count: current.mine.party, state: partyState(current.mine) })
        : current.active ? tr('gems.theOutingStillTakesPlace') : tr('gems.theOutingHasEnded');
      if (alive.current) setMessage(tr('gems.interruptedResult', { meeting: current.meeting, result, state }));
    } catch {
      if (alive.current)
        setMessage(
          tr('gems.theResultStillUnavailableRecheckWhen'),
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
            {tr('gems.savedSubmission', { what: s.kind === "publish"
              ? tr('gems.livePlanPublication')
              : s.kind === "schedule"
                ? tr('gems.scheduledOuting')
                : tr('gems.mediaContribution'),
              where: s.body.meeting != null ? String(s.body.meeting) : audienceWord(String(s.body.audience ?? "")),
              when: s.body.startsAt != null ? formatStoredInstant(String(s.body.startsAt)) : String(s.body.asset ?? s.body.path ?? "") })}
          </Text>
          <SmallButton
            label={tr('gems.retryTheOriginalSubmission')}
            disabled={busy}
            onPress={() => {
              setBusy(true);
              void retryRoamSubmission(viewer, s)
                .then((r) => {
                  if (alive.current) setMessage(receiptMessage[r.outcome] ?? tr('gems.sentAndRecorded'));
                })
                .catch((e) => {
                  if (alive.current) setMessage(errorCopy(e, tr('gems.theResultStillUnavailableTryAgainWhen')));
                })
                .finally(() => {
                  if (alive.current) setBusy(false);
                });
            }}
          />
          <SmallButton
            label={tr('gems.forgetLocalRetry')}
            disabled={busy}
            onPress={() => {
              void forgetSubmission(viewer, s).catch(() =>
                setMessage(tr('gems.couldNotClearRetry')),
              );
            }}
          />
        </View>
      ))}
      {ids.map((id, i) => (
        <SmallButton
          key={id}
          label={ids.length > 1 ? tr('gems.checkInterruptedRequestNumber', { number: i + 1 }) : tr('gems.checkInterruptedRequest')}
          disabled={busy}
          onPress={() => void check(id)}
        />
      ))}
      {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    </View>
  );
}
