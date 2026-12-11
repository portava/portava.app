import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import LivePlans from "../../../../app/roam/live-plans.tsx";
import NamedOffer from "../../../../app/roam/offer/[token].tsx";
import { TripRoamPanel } from "../../trips/TripRoamPanel.tsx";
import { getTripMembers } from "../../../services/friends.ts";
import {
  actOnOuting,
  assistance,
  openLivePlans,
  myLivePlans,
  tripOutingPanel,
  tripPartyAction,
} from "../../../services/roamOutings.ts";
jest.mock("../InterruptedRoamActions.tsx", () => ({
  InterruptedRoamActions: () => null,
}));
jest.mock("expo-router", () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ token: "private-offer" }),
}));
jest.mock("../../../context/SessionContext.tsx", () => ({
  useSession: () => ({ userId: "me" }),
}));
jest.mock("../../../context/FeatureFlagsContext.tsx", () => ({
  useFeatureFlags: () => ({ isEnabled: () => true }),
}));
jest.mock("../../../services/friends.ts", () => ({
  getTripMembers: jest.fn(),
}));
jest.mock("../../../services/roamOutings.ts", () => ({
  actOnOuting: jest.fn(),
  assistance: jest.fn(),
  openLivePlans: jest.fn(),
  myLivePlans: jest.fn(),
  tripOutingPanel: jest.fn(),
  tripPartyAction: jest.fn(),
}));
async function tap(text: string) {
  await act(async () => {
    fireEvent.press(screen.getByText(text));
  });
}
async function edit(label: string, text: string) {
  await act(async () => {
    fireEvent.changeText(screen.getByLabelText(label), text);
  });
}
beforeEach(() => jest.resetAllMocks());
it("clears a public card on party edit and requires a second tap on a newly reviewed selection", async () => {
  const card = {
    id: "public",
    place: "Square",
    activity: "Walk",
    meeting: "Arch",
    checkpoint: 2,
    meetUntil: "2040-06-01T10:00:00Z",
    remaining: 4,
  };
  jest
    .mocked(openLivePlans)
    .mockResolvedValueOnce({ cards: [{ ...card, card: "first", party: 1 }] })
    .mockResolvedValueOnce({ cards: [{ ...card, card: "second", party: 2 }] });
  jest.mocked(myLivePlans).mockResolvedValue({ outings: [] });
  jest.mocked(actOnOuting).mockResolvedValue({ outcome: "pending", party: 2 });
  await render(<LivePlans />);
  expect(openLivePlans).not.toHaveBeenCalled();
  await edit("City", "City");
  await tap("Show outings happening now");
  await edit("Party size", "2");
  expect(screen.queryByText("Request 1 places")).toBeNull();
  expect(actOnOuting).not.toHaveBeenCalled();
  await tap("Show outings happening now");
  await tap("Request 2 places");
  expect(actOnOuting).toHaveBeenCalledWith(
    expect.objectContaining({ id: "public", checkpoint: 2 }),
    { action: "request", party: 2, card: "second" },
  );
  expect(
    await screen.findByText("Booking result: pending for 2."),
  ).toBeTruthy();
});
it("requires the recipient to review and apply to a named offer on separate taps", async () => {
  jest
    .mocked(assistance)
    .mockResolvedValueOnce({
      token: "private-offer",
      meeting: "Arch",
      party: 2,
      checkpoint: 2,
      expires: "2040-06-01T10:00:00Z",
    })
    .mockResolvedValueOnce({ outcome: "requested", party: 2 });
  await render(<NamedOffer />);
  expect(assistance).not.toHaveBeenCalled();
  await tap("Review my offer");
  expect(assistance).toHaveBeenCalledTimes(1);
  await tap("Apply for 2 places");
  expect(assistance).toHaveBeenLastCalledWith({
    action: "file",
    token: "private-offer",
  });
});
it("submits the selected Trips roster as a proposal and leaves each person's consent outstanding", async () => {
  jest.mocked(tripOutingPanel).mockResolvedValue({
    choices: [
      {
        stop: "s",
        title: "Shared stop",
        version: 3,
        outing: "o",
        activity: "Walk",
        meeting: "Arch",
        checkpoint: 4,
        starts_at: "2040-05-01T01:00:00Z",
        ends_at: "2040-05-01T03:00:00Z",
      },
    ],
    links: [],
  });
  jest.mocked(getTripMembers).mockResolvedValue({
    ok: true,
    data: {
      members: [
        { id: "friend", name: "Alex", handle: "alex", avatarUrl: null },
      ],
    },
  });
  await render(<TripRoamPanel trip="trip" viewer="me" />);
  await tap("Review Roam outings for this trip");
  await tap("Include Alex");
  await tap("Propose for 2");
  expect(tripPartyAction).toHaveBeenCalledTimes(1);
  expect(tripPartyAction).toHaveBeenCalledWith(expect.any(String), {
    action: "propose",
    stop: "s",
    version: 3,
    outing: "o",
    checkpoint: 4,
    people: ["friend", "me"],
  });
});
