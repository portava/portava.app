import React, { useEffect, useRef, useState } from "react";
import { AppState, Text, type StyleProp, type TextStyle } from "react-native";
import { RoamNotice, roam } from "./roamLook.tsx";
import { dayTime } from "../../lib/dateTime/dayTime.ts";

type Held = { state?: string | null; heldUntil?: string | null };

/** Places held after a withdrawal were released. The booker can still close the request. */
export const lapsedHold = (party: Held) =>
  !!party.heldUntil && party.state === "expired";

/** During a hold the server still reports "approved". Nobody may go yet. */
export const partyState = (party: Held) =>
  party.heldUntil && party.state === "approved"
    ? "not confirmed"
    : (party.state ?? "unavailable");

/** The same as the end of a sentence: "Your party of 2 is checked in". */
export const partyWords = (party: Held) => {
  const state = partyState(party);
  return state === "reconfirm" ? "not confirmed for the changed meeting" : state.replaceAll("_", " ");
};

/** In the list of the host: a party that has not answered to a changed meeting cannot be approved, whatever its state. */
export const queueWords = (party: Held & { checkpoint: number }, checkpoint: number) =>
  party.checkpoint === checkpoint || party.state === "reconfirm" ? partyWords(party) : `${partyWords(party)}, has to accept the changed meeting first`;

/** The state of the viewer's own party on its ticket: "Pending for 2". An offer of places can have ended since it was read. */
export const partySign = (party: Held & { party: number }) => {
  if (party.state === "held") return `Last reported seat hold for ${party.party}`;
  if (party.state === "reconfirm") return `Party of ${party.party} ${partyWords(party)}`;
  const words = partyWords(party);
  return `${words.charAt(0).toUpperCase()}${words.slice(1)} for ${party.party}`;
};

/** What a withdrawal did to a group's places. The server decides when they are
 * released. This only stops the claim that they are held once that time has
 * passed here, and then calls `onLapse` once so the screen can read again. */
export function HoldNotice({
  state,
  heldUntil,
  onLapse,
  style,
  boxed,
}: Held & { onLapse?: () => void; style?: StyleProp<TextStyle>; /** On the panel of a warning, as the pages for outings show it. */ boxed?: boolean }) {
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
  const words = (
    <Text style={boxed ? [roam.strong, style] : style}>
      {!held
        ? "Someone withdrew and these places were released."
        : !Number.isFinite(until)
          ? "Someone withdrew. These places may be on hold. Refresh to check."
          : until > Math.max(now, Date.now())
            ? `Someone withdrew. Places are held until ${dayTime(until)}. Everyone in the group has to approve again before then, or the places are released.`
            : "Someone withdrew and the time to approve again has passed. Refresh to check these places."}
    </Text>
  );
  return boxed ? <RoamNotice>{words}</RoamNotice> : words;
}
