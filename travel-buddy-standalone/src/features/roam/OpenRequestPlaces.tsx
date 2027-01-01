/**
 * What is still open from an earlier step on Live Plans: requests whose answer was lost, and what can be withdrawn.
 * Where each of them stands is decided in openRequestPlace.ts, once, while the page opens.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import type { RoamWithdrawal } from "../../services/roamOutings.ts";
import { LostRequests, useLostAnswers, type LostAnswers } from "./InterruptedRoamActions.tsx";
import { WithdrawableRoam } from "./WithdrawableRoam.tsx";
import { ARRIVING_MS, openRequestPlace, outingKey, submissionKey, withdrawalsAbove, type OpenRequestPlace } from "./openRequestPlace.ts";

export interface OpenRequests {
  viewer: string;
  lost: LostAnswers;
  /** Null until the list of what can be withdrawn was read. `outings`: the ones that stand above the search. */
  withdrawals: { above: boolean; outings: string[] } | null;
  read: (items: RoamWithdrawal[] | null) => void;
  /** The list has just come in, or has just become another one. */
  arriving: () => boolean;
}

/** `opening` keeps its identity. It says whether something may still be put above the search. */
export function useOpenRequests(viewer: string, opening: () => boolean): OpenRequests {
  const lost = useLostAnswers(viewer, opening);
  const [withdrawals, setWithdrawals] = useState<OpenRequests["withdrawals"]>(null);
  const arrival = useRef<ReturnType<typeof setTimeout> | null>(null), shown = useRef("");
  useEffect(() => () => { if (arrival.current) clearTimeout(arrival.current); }, []);
  const arriving = useCallback(() => arrival.current !== null, []);
  const read = useCallback((items: RoamWithdrawal[] | null) => {
    // The same list read again moves nothing on the page, so its buttons keep working.
    const listed = (items ?? []).map((item) => item.kind + item.id).join();
    if (listed !== shown.current) {
      if (arrival.current) clearTimeout(arrival.current);
      arrival.current = setTimeout(() => { arrival.current = null; }, ARRIVING_MS);
    }
    shown.current = listed;
    const first = opening();
    setWithdrawals((last) => {
      const above = last ? last.above : withdrawalsAbove(items, first);
      const found = above ? (items ?? []).map((item) => outingKey(item.outing)) : [];
      return { above, outings: [...new Set([...(last?.outings ?? []), ...found])] };
    });
  }, [opening]);
  return { viewer, lost, withdrawals, read, arriving };
}

export function OpenRequestsAt({ open, place, onAnswer }: { open: OpenRequests; place: OpenRequestPlace; onAnswer?: () => void }) {
  const { viewer, lost, withdrawals } = open;
  const here = (key: string) => openRequestPlace(key, lost.before, withdrawals?.outings) === place;
  return (
    <LostRequests
      viewer={viewer}
      ids={lost.ids.filter((id) => here(outingKey(id)))}
      submissions={lost.submissions.filter((sent) => here(submissionKey(sent)))}
      all={lost.ids}
      hold={lost.hold}
      onAnswer={onAnswer}
    />
  );
}

/**
 * The search and its results, with what is open around them. The search itself is never moved, so a field keeps its
 * focus, and a list that comes late stands after the results, so that it does not push away what somebody reads there.
 */
export function AroundSearch({ open, onAnswer, children: [search, results] }: {
  open: OpenRequests; onAnswer?: () => void; children: [search: React.ReactNode, results: React.ReactNode];
}) {
  // Until the list was read nothing of it is drawn. By its key it goes below without starting over.
  const above = open.withdrawals?.above ?? true;
  const withdraw = <WithdrawableRoam key="withdraw" onRead={open.read} arriving={open.arriving} />;
  return (
    <>
      {[
        <OpenRequestsAt key="above" open={open} place="above" onAnswer={onAnswer} />,
        above ? withdraw : null,
        <React.Fragment key="search">{search}</React.Fragment>,
        <OpenRequestsAt key="beside" open={open} place="search" onAnswer={onAnswer} />,
        <React.Fragment key="results">{results}</React.Fragment>,
        above ? null : withdraw,
      ]}
    </>
  );
}
