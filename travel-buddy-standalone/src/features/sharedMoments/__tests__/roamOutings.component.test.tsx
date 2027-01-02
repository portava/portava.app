import { AppState } from "react-native";
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { RoamOutingsPanel } from "../RoamOutingsPanel.tsx";
import { partySign, queueWords } from "../../roam/HoldNotice.tsx";
import {
  actOnOuting,
  listOutings,
  type RoamOuting,
} from "../../../services/roamOutings.ts";
import { dayTime } from "../../../lib/dateTime/dayTime.ts";

jest.mock("../../roam/InterruptedRoamActions.tsx", () => ({
  ...jest.requireActual("../../roam/InterruptedRoamActions.tsx"),
  InterruptedRoamActions: () => null,
}));
jest.mock("../../../context/SessionContext.tsx", () => ({
  ...jest.requireActual("../../../context/SessionContext.tsx"),
  useSession: () => ({ userId: "actor" }),
}));
jest.mock("../../../services/roamOutings.ts", () => ({
  ...jest.requireActual("../../../services/roamOutings.ts"),
  listOutings: jest.fn(),
  actOnOuting: jest.fn(),
  createOuting: jest.fn(),
}));
const list = jest.mocked(listOutings),
  submit = jest.mocked(actOnOuting);
/** The year these dates lie in: always 14 years ahead, so that none of them is ever over. */
const YEAR = new Date().getFullYear() + 14;
const stop: RoamOuting = {
  id: "outing",
  meeting: "Museum",
  capacity: 3,
  remaining: 3,
  started: false,
  allowLate: true,
  waitlistEnabled: true,
  active: true,
  open: true,
  canRequest: true,
  checkpoint: 2,
  startsAt: `${YEAR}-01-01T10:00:00Z`,
  endsAt: `${YEAR}-01-01T12:00:00Z`,
  requestUntil: `${YEAR}-01-01T10:05:00Z`,
  decisionUntil: `${YEAR}-01-01T10:10:00Z`,
  meetUntil: `${YEAR}-01-01T10:15:00Z`,
  host: false,
  myRole: "guest",
  hostId: "host",
  cohosts: null,
  holdSeconds: 6,
  reconfirmSeconds: 10,
  mine: null,
  queue: null,
};
const party = {
  requestId: "party-request",
  checkpoint: 2,
  party: 2,
  state: "pending" as const,
  deadline: stop.decisionUntil,
};
async function open() {
  await render(<RoamOutingsPanel momentId="moment" canSchedule={false} />);
  expect(submit).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.press(screen.getByText("View dated outings"));
  });
}
beforeEach(() => {
  jest.resetAllMocks();
  jest
    .spyOn(AppState, "addEventListener")
    .mockReturnValue({ remove: jest.fn() });
});

it("sends the reviewed party and renders the current pending entry after a request", async () => {
  list
    .mockResolvedValueOnce({ outings: [stop] })
    .mockResolvedValue({ outings: [{ ...stop, mine: party }] });
  submit.mockResolvedValue({ outcome: "pending" });
  await open();
  await act(async () => {
    fireEvent.changeText(screen.getByLabelText(`Party size, Museum, ${dayTime(stop.startsAt)}`), "2");
  });
  await act(async () => {
    fireEvent.press(screen.getByText("Request places"));
  });
  expect(submit).toHaveBeenCalledWith(stop, {
    action: "request",
    party: 2,
  });
  expect(await screen.findByText("Pending for 2")).toBeTruthy();
  expect(screen.queryByText("Approved for 2")).toBeNull();
});

it("sends the host-reviewed request identity and party for this occurrence", async () => {
  const hosted = {
    ...stop,
    host: true,
    myRole: "cohost" as const,
    queue: [{ ...party, bookerId: "traveler", bookerHandle: "traveler" }],
  };
  list
    .mockResolvedValueOnce({ outings: [hosted] })
    .mockResolvedValue({ outings: [{ ...hosted, remaining: 1, queue: [] }] });
  submit.mockResolvedValue({ outcome: "approved" });
  await open();
  await act(async () => {
    fireEvent.press(screen.getByText("Approve party of 2"));
  });
  expect(submit).toHaveBeenCalledWith(hosted, {
    action: "approve",
    party: 2,
    bookerId: "traveler",
    requestId: party.requestId,
  });
  expect(screen.queryByText("Approve party of 2")).toBeNull();
});

it("requires an explicit tap after an uncertain response and refresh", async () => {
  list.mockResolvedValue({ outings: [stop] });
  submit
    .mockRejectedValueOnce(new Error("Connection interrupted"))
    .mockResolvedValueOnce({ outcome: "pending" });
  await open();
  await act(async () => {
    fireEvent.press(screen.getByText("Request places"));
  });
  expect(await screen.findByText("Connection interrupted")).toBeTruthy();
  await act(async () => {
    fireEvent.press(screen.getByText("Refresh outings"));
  });
  await act(async () => {
    fireEvent.press(screen.getByText("Request places"));
  });
  expect(submit.mock.calls[0]![1]).toEqual(submit.mock.calls[1]![1]);
});

it("moves the reviewed checkpoint and reloads the revised meeting", async () => {
  const host = { ...stop, host: true, myRole: "host" as const };
  list.mockResolvedValueOnce({ outings: [host] }).mockResolvedValue({
    outings: [{ ...host, meeting: "East entry", checkpoint: 3 }],
  });
  submit.mockResolvedValue({ outcome: "moved" });
  await open();
  await act(async () => {
    fireEvent.press(screen.getByText("Move meeting"));
  });
  await act(async () => {
    fireEvent.changeText(
      screen.getByLabelText(/^New meeting point, Museum, /),
      "East entry",
    );
  });
  await act(async () => {
    fireEvent.press(screen.getByText("Confirm meeting change"));
  });
  expect(submit).toHaveBeenCalledWith(host, {
    action: "move",
    meeting: "East entry",
    meetUntil: new Date(stop.meetUntil).toISOString(),
  });
  expect(await screen.findByText("East entry")).toBeTruthy();
});

it("names the outing on every button and field, so that no place is asked for at the wrong one", async () => {
  const later = { ...stop, id: "later", startsAt: "2040-01-02T10:00:00Z" }, full = { ...stop, id: "full", meeting: "Station", remaining: 0 };
  list.mockResolvedValue({ outings: [stop, later, full] });
  submit.mockResolvedValue({ outcome: "pending" });
  await open();
  await act(async () => { fireEvent.press(screen.getByRole("button", { name: `Request places, Museum, ${dayTime(later.startsAt)}` })); });
  expect(submit).toHaveBeenCalledWith(later, { action: "request", party: 1 });
  expect(screen.getByRole("button", { name: `Join waitlist, Station, ${dayTime(stop.startsAt)}` })).toBeTruthy();
  const names = screen.getAllByRole("button").map((button) => button.props.accessibilityLabel).filter(Boolean);
  expect(names).toHaveLength(3);
  expect(new Set(names).size).toBe(3);
});

it("names the traveler and the outing where a host approves, and has no two buttons that sound the same", async () => {
  const host = { ...stop, host: true, myRole: "host" as const, queue: [
    { ...party, requestId: "a", bookerId: "a", bookerHandle: "lab_ana" }, { ...party, requestId: "b", bookerId: "b", bookerHandle: "lab_ben" }] };
  list.mockResolvedValue({ outings: [host, { ...host, id: "two", meeting: "Station" }] });
  submit.mockResolvedValue({ outcome: "approved" });
  await open();
  await act(async () => { fireEvent.press(screen.getByRole("button", { name: `Approve party of 2, @lab_ben, Station, ${dayTime(stop.startsAt)}` })); });
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ id: "two" }), expect.objectContaining({ requestId: "b" }));
  const names = screen.getAllByRole("button").map((button) => button.props.accessibilityLabel).filter(Boolean);
  expect(names.length).toBeGreaterThan(10);
  expect(new Set(names).size).toBe(names.length);
});

it("opens a recap only once the outing has begun, also when it is over", async () => {
  list.mockResolvedValue({ outings: [stop, { ...stop, id: "over", meeting: "Station", started: true, active: false }] });
  await open();
  expect(screen.getAllByText("Outing recap")).toHaveLength(1);
  expect(screen.getByRole("button", { name: `Outing recap, Station, ${dayTime(stop.startsAt)}` })).toBeTruthy();
});

it.each([
  [{ state: "pending" }, "Pending for 2"], [{ state: "waitlisted" }, "Waitlisted for 2"], [{ state: "approved" }, "Approved for 2"],
  [{ state: "approved", heldUntil: stop.meetUntil }, "Not confirmed for 2"], [{ state: "checked_in" }, "Checked in for 2"],
  [{ state: "held" }, "Last reported seat hold for 2"], [{ state: "reconfirm" }, "Party of 2 not confirmed for the changed meeting"],
])("says the state of a party in words: %j", (state, words) => {
  expect(partySign({ party: 2, ...state })).toBe(words);
});

it("tells guest and host in words that a changed meeting is not confirmed", async () => {
  const waiting = { ...party, state: "reconfirm" as const, checkpoint: 1 };
  list.mockResolvedValue({ outings: [{ ...stop, mine: waiting },
    { ...stop, id: "hosted", host: true, myRole: "host" as const, queue: [{ ...waiting, bookerId: "a", bookerHandle: "lab_ana" }] }] });
  await open();
  expect(screen.getByText("Party of 2 not confirmed for the changed meeting")).toBeTruthy();
  expect(screen.getByText("@lab_ana · 2 guests · not confirmed for the changed meeting")).toBeTruthy();
  expect(screen.queryByText(/reconfirm/i)).toBeNull();
});

it("tells a host why a party cannot be approved after the meeting was changed", async () => {
  // The server leaves such a party "pending" and only its checkpoint is behind (roam_admission_command, op move).
  const behind = { ...party, checkpoint: 1, bookerId: "a", bookerHandle: "lab_ana" };
  list.mockResolvedValue({ outings: [{ ...stop, host: true, myRole: "host" as const, queue: [behind] }] });
  await open();
  expect(screen.getByText("@lab_ana · 2 guests · pending, has to accept the changed meeting first")).toBeTruthy();
  expect(screen.getByRole("button", { name: /^Approve party of 2, @lab_ana/ })).toBeDisabled();
  expect(queueWords({ state: "waitlisted", checkpoint: 2 }, 2)).toBe("waitlisted");
  expect(queueWords({ state: "reconfirm", checkpoint: 1 }, 2)).toBe("not confirmed for the changed meeting");
});

it("keeps the outings after a refusal, read again, with the answer on the card that was pressed", async () => {
  const other = { ...stop, id: "other", meeting: "Harbor" };
  list.mockResolvedValueOnce({ outings: [stop, other] }).mockResolvedValue({ outings: [{ ...stop, remaining: 1 }, other] });
  submit.mockRejectedValue(new Error("This outing does not have enough free places for this party."));
  await open();
  const press = (name: string) => act(async () => { fireEvent.press(screen.getByRole("button", { name })); });
  await press(`Request places, Museum, ${dayTime(stop.startsAt)}`);
  expect(screen.getByText("Harbor")).toBeTruthy();
  expect(screen.getByText(`1 of ${stop.capacity} guest places available`)).toBeTruthy();
  expect(screen.getAllByText("This outing does not have enough free places for this party.")).toHaveLength(1);
  const all = JSON.stringify(screen.toJSON());
  const said = all.indexOf("does not have enough free places");
  expect(said).toBeGreaterThan(all.indexOf("Museum"));
  expect(said).toBeLessThan(all.indexOf("Harbor"));
  // Reading the list again takes the old answer away.
  await act(async () => { fireEvent.press(screen.getByText("Refresh outings")); });
  expect(screen.queryByText("This outing does not have enough free places for this party.")).toBeNull();
});

it("says a refusal also when the outings cannot be read after it", async () => {
  list.mockResolvedValueOnce({ outings: [stop] }).mockRejectedValue(new Error(""));
  submit.mockRejectedValue(new Error("The host closed requests."));
  await open();
  await act(async () => { fireEvent.press(screen.getByText("Request places")); });
  expect(screen.getByText("The host closed requests.")).toBeTruthy();
  expect(screen.queryByText("Museum")).toBeNull();
});

it("keeps the answer to a request when only the list after it cannot be read", async () => {
  list.mockResolvedValueOnce({ outings: [stop] }).mockRejectedValue(new Error(""));
  submit.mockResolvedValue({ outcome: "pending" });
  await open();
  await act(async () => { fireEvent.press(screen.getByText("Request places")); });
  expect(screen.getByText("The host received the party request. The outings could not be loaded. Refresh to see them.")).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByText("Refresh outings")); });
  expect(screen.getByText("The outings could not be loaded. Please try again.")).toBeTruthy();
});

it("names a cohost as @handle on the button that removes them, as in the list above it", async () => {
  list.mockResolvedValue({ outings: [{ ...stop, host: true, myRole: "host" as const, cohosts: ["co"],
    approvers: [{ id: "co", handle: "lab_ana", role: "cohost" as const }] }] });
  await open();
  expect(screen.getByText("Remove cohost @lab_ana")).toBeTruthy();
  expect(screen.queryByText("Remove cohost lab_ana")).toBeNull();
});

it("requires a separate host confirmation to end an outing", async () => {
  const host = { ...stop, host: true, myRole: "cohost" as const };
  list
    .mockResolvedValueOnce({ outings: [host] })
    .mockResolvedValue({ outings: [{ ...host, active: false }] });
  submit.mockResolvedValue({ outcome: "ended" });
  await open();
  await act(async () => {
    fireEvent.press(screen.getByText("End outing"));
  });
  await act(async () => {
    fireEvent.press(screen.getByText("Cancel"));
  });
  expect(submit).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.press(screen.getByText("End outing"));
  });
  await act(async () => {
    fireEvent.press(screen.getByText("Confirm end outing"));
  });
  expect(submit).toHaveBeenCalledWith(host, {
    action: "end",
  });
  expect(screen.queryByText("End outing")).toBeNull();
});

it.each(["held", "reconfirm"] as const)(
  "closes the %s control at the owner's exclusive cutoff",
  async (state) => {
    const cutoff = Date.parse(stop.decisionUntil);
    jest.useFakeTimers();
    try {
      jest.setSystemTime(cutoff - 1);
      const hold = state === "held";
      list.mockResolvedValue({
        outings: [
          {
            ...stop,
            mine: {
              ...party,
              state,
              checkpoint: hold ? 2 : 1,
              deadline: hold ? stop.endsAt : stop.decisionUntil,
            },
          },
        ],
      });
      await open();
      const label = hold ? "Take offer for 2" : "Accept changed meeting";
      expect(screen.getByText(label)).toBeTruthy();
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(screen.queryByText(label)).toBeNull();
      expect(
        screen.getByText(
          hold ? "Seat hold expired" : "Meeting confirmation expired",
        ),
      ).toBeTruthy();
      expect(submit).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  },
);

it("says places are held after a withdrawal and offers no check-in until the hold is gone", async () => {
  const mine = { ...party, state: "approved" as const };
  const started = { ...stop, started: true };
  list
    .mockResolvedValueOnce({ outings: [{ ...started, mine: { ...mine, heldUntil: stop.meetUntil } }] })
    .mockResolvedValue({ outings: [{ ...started, mine }] });
  await open();
  const held = `Someone withdrew. Places are held until ${dayTime(stop.meetUntil)}. Everyone in the group has to approve again before then, or the places are released.`;
  expect(screen.getByText(held)).toBeTruthy();
  expect(screen.getByText("Not confirmed for 2")).toBeTruthy();
  expect(screen.queryByText("Approved for 2")).toBeNull();
  expect(screen.queryByText("Check in party")).toBeNull();
  expect(screen.getByText("Withdraw party")).toBeTruthy();
  await act(async () => {
    fireEvent.press(screen.getByText("Refresh outings"));
  });
  expect(screen.queryByText(held)).toBeNull();
  expect(screen.getByText("Check in party")).toBeTruthy();
});

it("stops saying places are held once that time passes while the list stays open", async () => {
  const limit = Date.now() + 60_000;
  list.mockResolvedValue({
    outings: [{ ...stop, mine: { ...party, state: "approved" as const, heldUntil: new Date(limit).toISOString() } }],
  });
  await open();
  expect(screen.getByText(/Places are held until/)).toBeTruthy();
  const clock = jest.spyOn(Date, "now").mockReturnValue(limit);
  try {
    // The phone slept through the timer. Coming back runs the check.
    const resumed = jest.mocked(AppState.addEventListener).mock.calls.map(([, listener]) => listener);
    expect(resumed.length).toBeGreaterThan(0);
    await act(async () => resumed.forEach((listener) => listener("active")));
    expect(screen.queryByText(/Places are held until/)).toBeNull();
    expect(screen.getByText(/the time to approve again has passed/)).toBeTruthy();
    expect(screen.queryByText("Approved for 2")).toBeNull();
  } finally {
    clock.mockRestore();
  }
});
