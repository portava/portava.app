import React, { useEffect, useRef, useState } from "react";
import { AppState, Text, type StyleProp, type TextStyle } from "react-native";
import { dayTime } from "../../lib/dateTime/dayTime.ts"; import { tr } from '../../i18n/index.ts'; import { roamWord } from './roamWords.ts';

type Held = { state?: string | null; heldUntil?: string | null };

/** Places held after a withdrawal were released. The booker can still close the request. */
export const lapsedHold = (party: Held) =>
  !!party.heldUntil && party.state === "expired";

/** During a hold the server still reports "approved". Nobody may go yet. Words to show, never to compare. */
export const partyState = (party: Held) =>
  roamWord(party.heldUntil && party.state === "approved"
    ? "not_confirmed"
    : (party.state ?? "unavailable"));

/** What a withdrawal did to a group's places. The server decides when they are
 * released. This only stops the claim that they are held once that time has
 * passed here, and then calls `onLapse` once so the screen can read again. */
export function HoldNotice({
  state,
  heldUntil,
  onLapse,
  style,
}: Held & { onLapse?: () => void; style?: StyleProp<TextStyle> }) {
  const until = Date.parse(heldUntil ?? "");
  const [now, setNow] = useState(Date.now);
  const lapse = useRef(onLapse);
  lapse.current = onLapse;
  const held = !!heldUntil && state !== "expired";
  useEffect(() => {
    if (!held || !(until > Date.now())) return;
    let timer: ReturnType<typeof setTimeout> | undefined,
      told = false;
    function sync() {
      clearTimeout(timer);
      const time = Date.now();
      if (until > time) {
        timer = setTimeout(sync, Math.min(until - time, 2_147_483_647));
      } else if (!told) {
        told = true;
        setNow(time);
        lapse.current?.();
      }
    }
    sync();
    // A suspended timer does not run. Check again when the app returns.
    const app = AppState.addEventListener("change", (next) => {
      if (next === "active") sync();
    });
    return () => {
      clearTimeout(timer);
      app.remove();
    };
  }, [held, until]);
  if (!heldUntil) return null;
  return (
    <Text style={style}>
      {!held
        ? tr('gems.someoneWithdrewThesePlacesWereReleased')
        : !Number.isFinite(until)
          ? tr('gems.someoneWithdrewThesePlacesMayHoldRefresh')
          : until > Math.max(now, Date.now())
            ? tr('gems.someoneWithdrewPlacesHeldUntilEveryone', { dateTime: dayTime(until) })
            : tr('gems.someoneWithdrewTimeApproveAgainHasPassed')}
    </Text>
  );
}
