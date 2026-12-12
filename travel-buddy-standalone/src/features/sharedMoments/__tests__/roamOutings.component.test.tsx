import { AppState } from "react-native";
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { RoamOutingsPanel } from "../RoamOutingsPanel.tsx";
import {
  actOnOuting,
  listOutings,
  type RoamOuting,
} from "../../../services/roamOutings.ts";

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
  startsAt: "2040-01-01T10:00:00Z",
  endsAt: "2040-01-01T12:00:00Z",
  requestUntil: "2040-01-01T10:05:00Z",
  decisionUntil: "2040-01-01T10:10:00Z",
  meetUntil: "2040-01-01T10:15:00Z",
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
    fireEvent.changeText(screen.getByLabelText("Party size"), "2");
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
      screen.getByLabelText("New meeting point"),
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
