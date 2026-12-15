import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AppState } from "react-native";
import { AssistancePanel } from "../AssistedOffers.tsx";
import LivePlans from "../../../../app/roam/live-plans.tsx";
import OutingDetail from "../../../../app/roam/outing/[id].tsx";
import { captureMessagingOwnerRequest } from "../../../services/messagingOwnerRequest.ts";
import NamedOffer from "../../../../app/roam/offer/[token].tsx";
import { VenueChoice, CohostInvitations } from "../PublicHosting.tsx";
import { RoamMediaMatches } from "../RoamMediaMatches.tsx";
import { router } from "expo-router";
import { TripRoamPanel } from "../../trips/TripRoamPanel.tsx";
import { getTripMembers } from "../../../services/friends.ts";
import {
  actOnOuting,
  openOutingDetail,
  assistance,
  findRoamVenues,
  updateCohost,
  cohostInvites,
  searchRoamMedia,
  openLivePlans,
  myLivePlans,
  tripOutingPanel,
  tripPartyAction,
} from "../../../services/roamOutings.ts";
jest.mock("../InterruptedRoamActions.tsx", () => ({
  ...jest.requireActual("../InterruptedRoamActions.tsx"),
  InterruptedRoamActions: () => null,
}));
jest.mock("expo-router", () => ({
  ...jest.requireActual("expo-router"),
  useFocusEffect: (cb: () => () => void) =>
    require("react").useEffect(cb, [cb]),
  router: { ...jest.requireActual("expo-router").router, push: jest.fn() },
  useLocalSearchParams: () => ({ token: "private-offer", id: "public" }),
}));
jest.mock("../../../context/SessionContext.tsx", () => ({
  ...jest.requireActual("../../../context/SessionContext.tsx"),
  useSession: () => ({ userId: "me" }),
}));
jest.mock("../../../context/FeatureFlagsContext.tsx", () => ({
  ...jest.requireActual("../../../context/FeatureFlagsContext.tsx"),
  useFeatureFlags: () => ({ isEnabled: () => true }),
}));
jest.mock("../../../services/messagingOwnerRequest.ts", () => ({
  ...jest.requireActual("../../../services/messagingOwnerRequest.ts"),
  captureMessagingOwnerRequest: jest.fn(jest.requireActual("../../../services/messagingOwnerRequest.ts").captureMessagingOwnerRequest),
}));
jest.mock("../../../services/friends.ts", () => ({
  ...jest.requireActual("../../../services/friends.ts"),
  getTripMembers: jest.fn(),
}));
jest.mock("../../../services/roamOutings.ts", () => ({
  ...jest.requireActual("../../../services/roamOutings.ts"),
  actOnOuting: jest.fn(),
  openOutingDetail: jest.fn(),
  assistance: jest.fn(),
  openLivePlans: jest.fn(),
  cohostInvites: jest.fn(),
  updateCohost: jest.fn(),
  findRoamVenues: jest.fn(),
  searchRoamMedia: jest.fn(),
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
beforeEach(() => {
  jest.resetAllMocks();
  jest
    .spyOn(AppState, "addEventListener")
    .mockReturnValue({ remove: jest.fn() });
  jest.mocked(cohostInvites).mockResolvedValue({ invites: [] });
});
it("selects a canonical venue by name and clears its ID when edited", async () => {
  const select = jest.fn();
  jest.mocked(findRoamVenues).mockResolvedValue({
    places: [{ id: "venue", name: "Museum", city: "City" }],
  });
  await render(<VenueChoice city="City" select={select} />);
  await edit("Public venue name", "Mus");
  await tap("Find venues");
  await tap("Museum · City");
  expect(select).toHaveBeenLastCalledWith("venue");
  await edit("Public venue name", "Station");
  expect(select).toHaveBeenLastCalledWith("");
});
it("accepts only the displayed cohost invitation and meeting revision", async () => {
  jest.mocked(cohostInvites).mockResolvedValue({
    invites: [
      {
        id: "invite",
        outing: "outing",
        checkpoint: 4,
        meeting: "Arch",
        handle: "alex",
        mine: true,
      },
    ],
  });
  jest.mocked(updateCohost).mockResolvedValue({ state: "accepted" });
  const changed = jest.fn(async () => {});
  await render(<CohostInvitations changed={changed} revision={1} />);
  expect(updateCohost).not.toHaveBeenCalled();
  await tap("Accept cohost authority");
  expect(updateCohost).toHaveBeenCalledWith("outing", {
    id: "invite",
    checkpoint: 4,
    action: "accept",
  });
  expect(changed).toHaveBeenCalledTimes(1);
});
it("rechecks a Direct match before opening a withdrawn source", async () => {
  const row = {
    asset: "asset",
    post: "post",
    title: "Museum chapter",
    score: 0.89,
  };
  jest
    .mocked(searchRoamMedia)
    .mockResolvedValueOnce({ direct: [row], related: [] })
    .mockResolvedValueOnce({ direct: [], related: [] });
  await render(<RoamMediaMatches city="City" query="entrance" />);
  expect(await screen.findByText("Direct media matches")).toBeTruthy();
  await tap("Museum chapter");
  expect(router.push).not.toHaveBeenCalled();
  expect(screen.queryByText("Museum chapter")).toBeNull();
});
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
  await tap("View outing details");
  expect(router.push).toHaveBeenCalledWith("/roam/outing/public");
  expect(actOnOuting).not.toHaveBeenCalled();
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
it("keeps the checked-in revision visible when the host moves and offers no reconfirmation", async () => {
  jest
    .mocked(tripOutingPanel)
    .mockResolvedValue({ choices: [], links: ["link"] });
  jest
    .mocked(getTripMembers)
    .mockResolvedValue({ ok: true, data: { members: [] } });
  jest
    .mocked(tripPartyAction)
    .mockResolvedValue({
      id: "link",
      outing: "outing",
      title: "Shared stop",
      meeting: "South gate",
      checkpoint: 3,
      reviewedCheckpoint: 2,
      memberCheckpoint: 2,
      booker: "me",
      attendees: ["me"],
      consentCount: 1,
      myConsent: true,
      currentState: "checked_in",
      wholePartyApproved: true,
      meetUntil: "2040-06-01T12:00:00Z",
      receipt: { outcome: "pending" },
    });
  await render(<TripRoamPanel trip="trip" viewer="me" />);
  await tap("Review Roam outings for this trip");
  expect(
    screen.getByText("Checked in at revision 2. Current meeting revision 3."),
  ).toBeTruthy();
  expect(screen.queryByText("Confirm my place at this meeting")).toBeNull();
  expect(
    screen.queryByText("Accept the revised meeting for this party"),
  ).toBeNull();
  expect(screen.getByText("Withdraw this party request")).toBeTruthy();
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

describe("exclusive offer deadlines", () => {
  const cutoff = Date.parse("2040-06-01T10:00:00Z");
  const card = {
    token: "private-offer",
    party: 2,
    meeting: "Arch",
    checkpoint: 2,
    expires: new Date(cutoff).toISOString(),
  };
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(cutoff - 1);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it("refuses a stale tap exactly at expiry before the timer runs", async () => {
    jest.mocked(assistance).mockResolvedValueOnce(card);
    await render(<NamedOffer />);
    await tap("Review my offer");
    expect(screen.getByText("Apply for 2 places")).toBeTruthy();
    jest.setSystemTime(cutoff);
    await tap("Apply for 2 places");
    expect(screen.getByText("Offer expired")).toBeTruthy();
    expect(assistance).toHaveBeenCalledTimes(1);
  });
  it("rechecks a reviewed backup offer when the app resumes after expiry", async () => {
    const listen = jest.spyOn(AppState, "addEventListener");
    jest
      .mocked(assistance)
      .mockResolvedValueOnce({ early: true, last: false })
      .mockResolvedValueOnce({
        denials: [
          { source: "s", denial: "d", party: 2, meeting: "Arch", venue: "v" },
        ],
      })
      .mockResolvedValueOnce({ cards: [card] });
    await render(<AssistancePanel />);
    await tap("Review backup and last-call offers");
    await tap("Check early backup for 2");
    expect(screen.getByText("Apply for 2 places")).toBeTruthy();
    jest.setSystemTime(cutoff + 1);
    await act(async () => {
      for (const [event, listener] of listen.mock.calls)
        if (event === "change") (listener as (state: string) => void)("active");
    });
    expect(screen.getByText("Offer expired")).toBeTruthy();
    expect(screen.queryByText("Apply for 2 places")).toBeNull();
    expect(assistance).toHaveBeenCalledTimes(3);
  });
  it("rechecks the Trips party response deadline independently of the meeting time", async () => {
    jest
      .mocked(tripOutingPanel)
      .mockResolvedValue({ choices: [], links: ["link"] });
    jest
      .mocked(getTripMembers)
      .mockResolvedValue({ ok: true, data: { members: [] } });
    jest
      .mocked(tripPartyAction)
      .mockResolvedValue({
        id: "link",
        outing: "out",
        title: "Shared stop",
        meeting: "Arch",
        checkpoint: 3,
        reviewedCheckpoint: 3,
        memberCheckpoint: 2,
        memberDeadline: card.expires,
        booker: "me",
        attendees: ["me"],
        consentCount: 1,
        myConsent: true,
        currentState: "reconfirm",
        wholePartyApproved: false,
        meetUntil: "2040-06-01T13:00:00Z",
        receipt: { outcome: "pending" },
      });
    await render(<TripRoamPanel trip="trip" viewer="me" />);
    await tap("Review Roam outings for this trip");
    expect(
      screen.getByText("Accept the revised meeting for this party"),
    ).toBeTruthy();
    jest.setSystemTime(cutoff);
    await tap("Accept the revised meeting for this party");
    expect(actOnOuting).not.toHaveBeenCalled();
    expect(screen.getByText("Meeting confirmation expired")).toBeTruthy();
  });
});

it("opens the authorized outing detail and releases its owner on exit", async () => {
  const owner={ownerId:"me",sessionId:"device",isCurrent:()=>true,invalidate:jest.fn()};
  jest.mocked(captureMessagingOwnerRequest).mockReturnValueOnce(owner);
  jest.mocked(openOutingDetail).mockResolvedValueOnce({id:"public",meeting:"Arch",remaining:3,
    open:true,active:true,startsAt:"2040-06-01T10:00:00Z",endsAt:"2040-06-01T11:00:00Z",
    meetUntil:"2040-06-01T10:00:00Z"} as Awaited<ReturnType<typeof openOutingDetail>>);
  const view=await render(<OutingDetail />);
  expect(await screen.findByText("Meeting place · Arch")).toBeTruthy();
  expect(openOutingDetail).toHaveBeenCalledWith("public",owner);
  expect(actOnOuting).not.toHaveBeenCalled();
  await view.unmount();
  expect(owner.invalidate).toHaveBeenCalledTimes(1);
});
