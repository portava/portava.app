import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo, AppState } from "react-native";
import { AssistancePanel, HostAssistance } from "../AssistedOffers.tsx";
import { DeadlineButton } from "../../sharedMoments/RoamOutingsPanel.tsx";
import LivePlans from "../../../../app/roam/live-plans.tsx";
import OutingDetail from "../../../../app/roam/outing/[id].tsx";
import { captureMessagingOwnerRequest } from "../../../services/messagingOwnerRequest.ts";
import { captureObservedOwnerSnapshot } from "../../../services/observedOwnerSnapshot.ts";
import Recap from "../../../../app/roam/recap/[id].tsx";
import NamedOffer from "../../../../app/roam/offer/[token].tsx";
import { VenueChoice, CohostInvitations, InviteCohost } from "../PublicHosting.tsx";
import { WithdrawableRoam } from "../WithdrawableRoam.tsx";
import { pendingRoamOutings, pendingSubmissions } from "../../../services/roamRecovery.ts";
import { fetchOwnedApi } from "../../../services/ownedApiRequest.ts";
import { RoamMediaMatches } from "../RoamMediaMatches.tsx";
import { router } from "expo-router";
import { TripRoamPanel } from "../../trips/TripRoamPanel.tsx";
import { getTripInvitableUsers } from "../../../services/friends.ts";
import {
  actOnOuting, attachRoamMedia,
  openOutingDetail,
  assistance,
  readRoamRecap,
  groupRecap,
  ownedRoamSources,
  RoamRefusal,
  findRoamVenues,
  updateCohost,
  cohostInvites,
  searchRoamMedia,
  openLivePlans,
  openUpcomingPlans,
  myLivePlans,
  myRoamWithdrawals,
  resolveRoamAction,
  type RoamWithdrawal,
  type TripPartyReview,
  tripOutingPanel,
  tripPartyAction,
  reviewTripCoordinator,
  dispatchTripRoam,
} from "../../../services/roamOutings.ts";
import { dayTime } from "../../../lib/dateTime/dayTime.ts";
let mockRecovery: { onAnswer?: () => void } = {};
jest.mock("../InterruptedRoamActions.tsx", () => ({
  ...jest.requireActual("../InterruptedRoamActions.tsx"),
  InterruptedRoamActions: (props: { onAnswer?: () => void }) => { mockRecovery = props; return null; },
}));
// The same parts around the search of Live Plans. livePlansOpenRequests.component.test.tsx reads the real ones.
jest.mock("../OpenRequestPlaces.tsx", () => ({
  ...jest.requireActual("../OpenRequestPlaces.tsx"),
  useOpenRequests: () => null,
  OpenRequestsAt: () => null,
  AroundSearch: (props: { children: React.ReactNode }) => props.children,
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
  useSession: () => ({ userId: mockUser }),
}));
jest.mock("../../../context/FeatureFlagsContext.tsx", () => ({
  ...jest.requireActual("../../../context/FeatureFlagsContext.tsx"),
  useFeatureFlags: () => ({ isEnabled: () => true }),
}));
jest.mock("../../../services/messagingOwnerRequest.ts", () => ({
  ...jest.requireActual("../../../services/messagingOwnerRequest.ts"),
  captureMessagingOwnerRequest: jest.fn(jest.requireActual("../../../services/messagingOwnerRequest.ts").captureMessagingOwnerRequest),
}));
jest.mock("../../../services/observedOwnerSnapshot.ts", () => ({
  ...jest.requireActual("../../../services/observedOwnerSnapshot.ts"),
  captureObservedOwnerSnapshot: jest.fn(),
}));
jest.mock("../../../services/roamRecovery.ts", () => ({
  ...jest.requireActual("../../../services/roamRecovery.ts"),
  pendingRoamOutings: jest.fn(),
  pendingSubmissions: jest.fn(),
}));
jest.mock("../../../services/ownedApiRequest.ts", () => ({
  ...jest.requireActual("../../../services/ownedApiRequest.ts"),
  fetchOwnedApi: jest.fn(),
}));
jest.mock("../../../services/friends.ts", () => ({
  ...jest.requireActual("../../../services/friends.ts"),
  getTripInvitableUsers: jest.fn(),
}));
jest.mock("../../../services/roamOutings.ts", () => ({
  ...jest.requireActual("../../../services/roamOutings.ts"),
  actOnOuting: jest.fn(), attachRoamMedia: jest.fn(),
  openOutingDetail: jest.fn(),
  assistance: jest.fn(),
  readRoamRecap: jest.fn(),
  groupRecap: jest.fn(),
  ownedRoamSources: jest.fn(),
  openLivePlans: jest.fn(),
  openUpcomingPlans: jest.fn(),
  cohostInvites: jest.fn(),
  updateCohost: jest.fn(),
  findRoamVenues: jest.fn(),
  searchRoamMedia: jest.fn(),
  myLivePlans: jest.fn(),
  myRoamWithdrawals: jest.fn(),
  resolveRoamAction: jest.fn(),
  tripOutingPanel: jest.fn(),
  tripPartyAction: jest.fn(),
  reviewTripCoordinator: jest.fn(),
  dispatchTripRoam: jest.fn(),
}));
/** The year these dates lie in: always 14 years ahead, so that none of them is ever over. */
const YEAR = new Date().getFullYear() + 14;
let mockUser = "me";
async function tap(text: string) {
  await act(async () => {
    fireEvent.press(screen.getByText(text));
  });
}
async function tapWhenShown(text: string) {
  await screen.findByText(text);
  await tap(text);
}
async function edit(label: string, text: string) {
  await act(async () => {
    fireEvent.changeText(screen.getByLabelText(label), text);
  });
}
beforeEach(() => {
  jest.resetAllMocks();
  mockUser = "me";
  jest
    .spyOn(AppState, "addEventListener")
    .mockReturnValue({ remove: jest.fn() });
  // The pages' pictures and headlines ask for the motion setting, whose answer the reset above took away too.
  jest.spyOn(AccessibilityInfo, "isReduceMotionEnabled").mockResolvedValue(true);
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
  // The handle in it is that of the person who is asked (roam_host_invites, 4248), so it names nobody who asks.
  expect(screen.getByText(/^The host of the outing at Arch asks you to host it together\./)).toBeTruthy();
  expect(screen.queryByText(/@alex/)).toBeNull();
  await tap("Host it together");
  expect(updateCohost).toHaveBeenCalledWith("outing", {
    id: "invite",
    checkpoint: 4,
    action: "accept",
  });
  expect(changed).toHaveBeenCalledTimes(1);
});
describe("an answer about hosting together that did not come", () => {
  const invite = { id: "invite", outing: "outing", checkpoint: 4, meeting: "Arch", handle: "alex", mine: true };
  const offline = () => Promise.reject(new TypeError("Failed to fetch"));
  const unknown = /^We could not confirm this\./;

  it("is not told as nothing changed, and a list that cannot be read is not told as a refusal", async () => {
    jest.mocked(cohostInvites).mockResolvedValue({ invites: [invite] });
    jest.mocked(updateCohost).mockImplementationOnce(offline).mockResolvedValue({ state: "accepted" });
    await render(<CohostInvitations changed={offline} revision={1} />);
    await tap("Host it together");
    expect(screen.getByText(unknown)).toBeTruthy();
    expect(screen.queryByText(/Nothing was changed/)).toBeNull();
    await tap("Host it together");
    expect(screen.getByText("This was recorded. Refresh your outings to see how they stand.")).toBeTruthy();
  });

  it("does not say whether the person or the outing was the reason when the server only says not found", async () => {
    jest.mocked(updateCohost).mockRejectedValueOnce(Object.assign(new RoamRefusal("no"), { status: 404 }));
    await render(<InviteCohost row={{ id: "outing", checkpoint: 4 } as never} changed={async () => {}} />);
    await edit("Cohost handle", "@nobody");
    await tap("Invite cohost");
    expect(screen.getByText("The invitation was not sent. Check the handle and refresh your outings. This person may not be open to it, or the outing may be over.")).toBeTruthy();
  });

  it("names the outing on what a host can press, where several outings stand on one page", async () => {
    const at = "2040-06-01T10:00:00Z", row = { id: "outing", checkpoint: 4, meeting: "Arch", startsAt: at } as never, name = `Arch, ${dayTime(at)}`;
    jest.mocked(assistance).mockResolvedValueOnce({ grants: [{ id: "g", lane: "early", releaseAt: at, cutoff: at, released: false }] });
    await render(<><InviteCohost row={row} changed={async () => {}} /><HostAssistance row={row} /></>);
    expect(screen.getByLabelText(`Cohost handle, ${name}`)).toBeTruthy();
    expect(screen.getByRole("button", { name: `Invite cohost, ${name}` })).toBeTruthy();
    await tap("Manage backup and last-call offers");
    for (const label of ["Stop early backup", "See the parties that applied", "Set the times for last-call offers"])
      expect(screen.getByRole("button", { name: `${label}, ${name}` })).toBeTruthy();
  });

  it("is not told as an invitation that was not sent", async () => {
    jest.mocked(updateCohost).mockImplementationOnce(offline).mockResolvedValue({ state: "invited" });
    await render(<InviteCohost row={{ id: "outing", checkpoint: 4 } as never} changed={offline} />);
    await edit("Cohost handle", "@alex");
    await tap("Invite cohost");
    expect(screen.getByText(unknown)).toBeTruthy();
    expect(screen.queryByText(/was not sent/)).toBeNull();
    await tap("Invite cohost");
    expect(screen.getByText("Invitation sent.")).toBeTruthy();
  });
});
it("tells a host who has answered the early parties that this is done, not that it can still be done", async () => {
  const grant = { id: "g", lane: "early" as const, releaseAt: "2040-06-01T10:00:00Z", cutoff: "2040-06-01T11:00:00Z", released: false };
  jest.mocked(assistance).mockResolvedValueOnce({ grants: [grant] }).mockResolvedValueOnce({ grants: [{ ...grant, released: true }] });
  await render(<HostAssistance row={{ id: "outing", checkpoint: 1 } as never} />);
  await tap("Manage backup and last-call offers");
  expect(screen.getByText(`Early backup: you can approve applications from ${dayTime(grant.releaseAt)}. Check-in ends ${dayTime(grant.cutoff)}.`)).toBeTruthy();
  await tap("Manage backup and last-call offers");
  expect(screen.getByText(`Early backup: you have answered the parties that applied. Check-in ends ${dayTime(grant.cutoff)}.`)).toBeTruthy();
  expect(screen.queryByText("See the parties that applied")).toBeNull();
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
  expect(await screen.findByText("Photos and videos that match")).toBeTruthy();
  await tap("Museum chapter");
  expect(router.push).not.toHaveBeenCalled();
  expect(screen.queryByText("Museum chapter")).toBeNull();
});
it.each([false, true])("requires an explicit review before an upcoming action (waitlist %s)", async (waitlist) => {
  const card = {
    id: "future", place: "Park", activity: "Walk", meeting: "Gate", checkpoint: 3, upcoming: true,
    waitlist, remaining: waitlist ? 1 : 4, party: 2, card: "scheduled-token",
    startsAt: `${YEAR}-06-01T10:00:00Z`, meetUntil: `${YEAR}-06-01T10:15:00Z`, requestUntil: `${YEAR}-06-01T09:50:00Z`,
  };
  jest.mocked(openUpcomingPlans).mockResolvedValueOnce({ cards: [card] });
  jest.mocked(myLivePlans).mockResolvedValue({ outings: [] });
  jest.mocked(actOnOuting).mockResolvedValue({ outcome: waitlist ? "waitlisted" : "pending", party: 2 });
  await render(<LivePlans />);
  await edit("City", "Lisbon");
  await edit("Party size", "2");
  expect(openUpcomingPlans).not.toHaveBeenCalled();
  await tap("Show upcoming outings");
  expect(openUpcomingPlans).toHaveBeenCalledWith("Lisbon", 2, undefined);
  expect(openLivePlans).not.toHaveBeenCalled();
  expect(actOnOuting).not.toHaveBeenCalled();
  expect(screen.getByLabelText(new RegExp('^Starts .*Jun 1, ' + YEAR))).toBeTruthy();
  expect(screen.getByText(/ places? available/)).toBeTruthy();
  // The server has not started it, and until then a recap can hold nothing.
  expect(screen.queryByText("Open outing recap")).toBeNull();
  expect(screen.getByRole("button", { name: `View outing details, Walk, Park, ${dayTime(card.startsAt)}` })).toBeTruthy();
  await tap(waitlist ? "Join waitlist for 2" : "Request 2 places");
  expect(actOnOuting).toHaveBeenCalledWith(card, {
    action: waitlist ? "waitlist" : "request", party: 2, card: card.card,
  });
});

it("tells whether the ranking switch is on, and never lists outings that were not read as none", async () => {
  jest.mocked(openLivePlans).mockResolvedValueOnce({ cards: [] });
  jest.mocked(myLivePlans).mockResolvedValue({ outings: [] });
  await render(<LivePlans />);
  const prefer = () => screen.getByRole("switch", { name: "Prefer available outings" });
  expect(prefer()).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Show outings happening now" })).toBeDisabled();
  expect(screen.getByText("Refresh to see the Live Plans you joined or host.")).toBeTruthy();
  await tap("Prefer available outings");
  expect(prefer()).toBeChecked();
  await edit("City", "Lisbon");
  await tap("Show outings happening now");
  expect(openLivePlans).toHaveBeenLastCalledWith("Lisbon", 1, undefined, true);
  expect(screen.queryByText("None right now. Live Plans you join or host appear here.")).toBeNull();
  await tap("Refresh my outings");
  expect(screen.getByText("None right now. Live Plans you join or host appear here.")).toBeTruthy();
});

it("says what the host allows when others sort by free places, and allows it only when asked", async () => {
  jest.mocked(ownedRoamSources).mockResolvedValue({ sources: [{ id: "post", place: "Park", venue: "v", title: "Morning walk", assets: [] }] });
  await render(<LivePlans />);
  await tap("Publish a Live Plan");
  const allow = () => screen.getByRole("switch", { name: "Allow sorting by free places" });
  expect(allow()).not.toBeChecked();
  expect(screen.getByText("Travelers who prefer available outings may then see yours lower down, or not at all, while others are already asking for its free places.")).toBeTruthy();
  await tap("Allow sorting by free places");
  expect(allow()).toBeChecked();
  expect(screen.getByRole("switch", { name: "Allow public contributions" })).not.toBeChecked();
});

it("says what could not be loaded, and keeps the answer to a request when only the list behind it cannot be read", async () => {
  const card = { id: "one", card: "one", activity: "Walk", place: "Park", meeting: "Arch", checkpoint: 2, party: 1, remaining: 4,
    meetUntil: "2040-06-01T10:00:00Z", requestUntil: "2040-06-01T09:59:00Z" };
  jest.mocked(openLivePlans).mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce({ cards: [card] });
  jest.mocked(myLivePlans).mockRejectedValue(new TypeError("Failed to fetch"));
  jest.mocked(actOnOuting).mockResolvedValue({ outcome: "pending", party: 1 });
  await render(<LivePlans />);
  await edit("City", "Lisbon");
  await tap("Show outings happening now");
  expect(screen.getByText("The outings could not be loaded. Check your connection and try again.")).toBeTruthy();
  await tap("Show outings happening now");
  await tap("Request 1 place");
  expect(screen.getByText("The host received the party request.")).toBeTruthy();
  expect(screen.getByText("Refresh to see the Live Plans you joined or host.")).toBeTruthy();
  await tap("Refresh my outings");
  expect(screen.getByText("Your outings could not be loaded. Check your connection and try again.")).toBeTruthy();
});

it.each([[409, true], [401, false]])("after a refusal (%s) my outings are read again and stay, unless the sign-in is gone", async (status, stay) => {
  const mine = { id: "own", meeting: "Harbor", startsAt: "2040-06-01T10:00:00Z", endsAt: "2040-06-01T12:00:00Z", published: true, started: false, allowLate: true,
    waitlistEnabled: true, approvers: [], checkpoint: 2, capacity: 8, remaining: 3, active: true, open: true, canRequest: false, requestUntil: "2040-06-01T09:00:00Z",
    decisionUntil: "2040-06-01T09:30:00Z", meetUntil: "2040-06-01T10:20:00Z", host: true, hostId: "me", cohosts: [], holdSeconds: 900, reconfirmSeconds: 1800,
    myRole: "host" as const, mine: null, queue: [] };
  jest.mocked(myLivePlans).mockResolvedValueOnce({ outings: [mine] }).mockResolvedValue({ outings: [{ ...mine, remaining: 1 }] });
  jest.mocked(actOnOuting).mockRejectedValue(Object.assign(new RoamRefusal("The answer is no."), { status }));
  await render(<LivePlans />);
  await tap("Refresh my outings");
  await tap("Pause admissions");
  expect(screen.getByText("The answer is no.")).toBeTruthy();
  expect(!!screen.queryByText("1 of 8 guest places available")).toBe(stay);
  expect(screen.queryByText("3 of 8 guest places available")).toBeNull();
});

it("names the outing on each of its buttons, so that two outings do not sound the same", async () => {
  const card = { activity: "Walk", meeting: "Arch", checkpoint: 2, party: 1, remaining: 4,
    meetUntil: "2040-06-01T10:00:00Z", requestUntil: "2040-06-01T09:59:00Z" };
  jest.mocked(openLivePlans).mockResolvedValueOnce({ cards: [
    { ...card, id: "one", card: "one", place: "Square" }, { ...card, id: "two", card: "two", place: "Park" },
  ] });
  await render(<LivePlans />);
  await edit("City", "Lisbon");
  await tap("Show outings happening now");
  await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Open outing recap, Walk, Park" })); });
  expect(router.push).toHaveBeenLastCalledWith("/roam/recap/two");
  await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Open outing recap, Walk, Square" })); });
  expect(router.push).toHaveBeenLastCalledWith("/roam/recap/one");
  expect(screen.getByRole("button", { name: "View outing details, Walk, Square" })).toBeTruthy();
  await act(async () => { fireEvent.press(screen.getByRole("button", { name: "Request 1 place, Walk, Square" })); });
  expect(actOnOuting).toHaveBeenLastCalledWith(expect.objectContaining({ id: "one" }), { action: "request", party: 1, card: "one" });
});

it("clears a public card on party edit and requires a second tap on a newly reviewed selection", async () => {
  const card = {
    id: "public",
    place: "Square",
    activity: "Walk",
    meeting: "Arch",
    checkpoint: 2,
    meetUntil: `${YEAR}-06-01T10:00:00Z`,
    requestUntil: `${YEAR}-06-01T09:59:00Z`,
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
  expect(screen.queryByText("Request 1 place")).toBeNull();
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
    await screen.findByText("The host received the party request."),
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
      expires: `${YEAR}-06-01T10:00:00Z`,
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
    .mocked(getTripInvitableUsers)
    .mockResolvedValue({ ok: true, data: { otherFollowers: [], groupMembers: [] } });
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
      meetUntil: `${YEAR}-06-01T12:00:00Z`,
      receipt: { outcome: "pending" },
    });
  await render(<TripRoamPanel trip="trip" viewer="me" />);
  await tap("Review Roam outings for this trip");
  expect(
    screen.getByText("Checked in. The meeting details changed after you agreed."),
  ).toBeTruthy();
  expect(screen.queryByText("Confirm my place at this meeting")).toBeNull();
  expect(
    screen.queryByText("Accept the revised meeting for this party"),
  ).toBeNull();
  expect(screen.getByText("Withdraw this party request")).toBeTruthy();
});
it("submits the selected Trips roster as a proposal and leaves each person's consent outstanding", async () => {
  const choices = [
    {
      stop: "s",
      title: "Shared stop",
      version: 3,
      outing: "o",
      activity: "Walk",
      meeting: "Arch",
      checkpoint: 4,
      starts_at: `${YEAR}-05-01T01:00:00Z`,
      ends_at: `${YEAR}-05-01T03:00:00Z`,
    },
  ];
  jest.mocked(tripOutingPanel).mockResolvedValue({ choices, links: [] });
  jest.mocked(getTripInvitableUsers).mockResolvedValue({
    ok: true,
    data: {
      otherFollowers: [], groupMembers: [
        { id: "friend", name: "Alex", handle: "alex", avatarUrl: null },
      ],
    },
  });
  await render(<TripRoamPanel trip="trip" viewer="me" />);
  await tap("Review Roam outings for this trip");
  await tap("Include Alex");
  jest.mocked(tripPartyAction).mockRejectedValueOnce(new Error("Response interrupted"));
  await tap("Propose for 2");
  expect(screen.getByText("Response interrupted")).toBeTruthy();
  expect(tripPartyAction).toHaveBeenCalledTimes(1);
  expect(tripPartyAction).toHaveBeenCalledWith(expect.any(String), {
    action: "propose",
    stop: "s",
    version: 3,
    outing: "o",
    checkpoint: 4,
    people: ["friend", "me"],
  });

  // Same review after a delayed response keeps its command identity.
  const first = jest.mocked(tripPartyAction).mock.calls[0]![0];
  await tap("Review Roam outings for this trip");
  await tap("Include Alex");
  await tap("Propose for 2");
  expect(jest.mocked(tripPartyAction).mock.calls.at(-1)?.[0]).toBe(first);
  jest.mocked(tripOutingPanel).mockResolvedValue({ choices, links: [first] });
  jest.mocked(tripPartyAction).mockResolvedValue({
    id: first, outing: "o", title: "Shared stop", meeting: "Arch", checkpoint: 4,
    reviewedCheckpoint: 4, memberCheckpoint: null, booker: "me", attendees: ["friend", "me"],
    consentCount: 2, myConsent: true, currentState: null, wholePartyApproved: false,
    meetUntil: `${YEAR}-05-01T03:00:00Z`, receipt: null,
  });
  await tap("Review Roam outings for this trip");
  await tap("Propose for 2");
  expect(jest.mocked(tripPartyAction).mock.calls.at(-2)?.[0]).toBe(first);

  // The owner retires this link after an overlapping withdrawal. A new
  // proposal for the same outing and people must get its own identity.
  jest.mocked(tripOutingPanel).mockResolvedValue({ choices, links: [] });
  await tap("Review Roam outings for this trip");
  expect(screen.queryByText("Request places for this party")).toBeNull();
  await tap("Propose for 2");
  const fresh = jest.mocked(tripPartyAction).mock.calls.at(-1)!;
  expect(fresh[0]).not.toEqual(first);
  expect(fresh[1]).toEqual(jest.mocked(tripPartyAction).mock.calls[0]![1]);
});

it.each(["withdrawn", "ended", "expired", "closed"])("retains the original receipt without offering new grants on a %s request", async currentState => {
  jest.mocked(tripOutingPanel).mockResolvedValue({ choices: [], links: ["link"] });
  jest.mocked(getTripInvitableUsers).mockResolvedValue({ ok: true, data: { otherFollowers: [], groupMembers: [] } });
  jest.mocked(tripPartyAction).mockResolvedValue({
    id: "link", outing: "o", title: "Museum", meeting: "Arch", checkpoint: 1,
    reviewedCheckpoint: 1, memberCheckpoint: 1, booker: "me", attendees: ["me"],
    consentCount: 0, myConsent: false, currentState, wholePartyApproved: false,
    meetUntil: `${YEAR}-05-01T03:00:00Z`, receipt: {outcome:"pending"},
  });
  await render(<TripRoamPanel trip="trip" viewer="me" />);
  await tap("Review Roam outings for this trip");
  expect(screen.getByText(new RegExp(`Your request was sent\\. It is now ${currentState}\\.`))).toBeTruthy();
  expect(screen.queryByText("Confirm my place at this meeting")).toBeNull();
  expect(screen.queryByText("Review coordinator permission")).toBeNull();
  expect(screen.queryByText("Request places for this party")).toBeNull();
  expect(screen.getByText("Withdraw coordinator permission")).toBeTruthy();
});

describe("exclusive offer deadlines", () => {
  const cutoff = Date.parse(`${YEAR}-06-01T10:00:00Z`);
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

  it("a foreground event already queued at unmount cannot restart a deadline timer", async () => {
    const view = await render(<DeadlineButton label="Join" closedLabel="Closed" until={cutoff + 60_000} busy={false} run={jest.fn()} />);
    const listeners = jest.mocked(AppState.addEventListener).mock.calls.filter(([event]) => event === "change");
    expect(listeners.length).toBeGreaterThan(0);
    await view.unmount();
    const count = jest.getTimerCount();
    for (const [, listener] of listeners) (listener as (s: string) => void)("active");
    expect(jest.getTimerCount()).toBe(count);
  });

  for (const earlier of ["request", "meeting"]) {
    it("closes a Live Plan at the earlier " + earlier + " deadline before a timer fires", async () => {
      const later = new Date(cutoff + 60_000).toISOString();
      jest.mocked(openLivePlans).mockResolvedValueOnce({ cards: [{
        id:"public", card:"reviewed", party:1, activity:"Walk", place:"Square",
        meeting:"Arch", checkpoint:2, remaining:4,
        meetUntil:earlier==="meeting"?card.expires:later,
        requestUntil:earlier==="request"?card.expires:later,
      }] });
      await render(<LivePlans />);
      await edit("City","City");
      await tap("Show outings happening now");
      jest.setSystemTime(cutoff);
      await tap("Request 1 place");
      expect(actOnOuting).not.toHaveBeenCalled();
      expect(screen.getByText("Requests closed")).toBeTruthy();
    });
  }
  it("discards a named offer after backgrounding and refuses a mismatched inspection",async()=>{
    jest.mocked(assistance).mockResolvedValueOnce(card).mockResolvedValueOnce({...card,token:"other"});
    await render(<NamedOffer />);
    await tap("Review my offer");
    expect(screen.getByText("Apply for 2 places")).toBeTruthy();
    await act(async()=>{
      for (const [event, listener] of jest.mocked(AppState.addEventListener).mock.calls)
        if(event==="change") (listener as (s:string)=>void)("background");
    });
    expect(screen.queryByText("Apply for 2 places")).toBeNull();
    await act(async()=>{
      for (const [event, listener] of jest.mocked(AppState.addEventListener).mock.calls)
        if(event==="change") (listener as (s:string)=>void)("active");
    });
    await tap("Review my offer");
    expect(screen.queryByText("Apply for 2 places")).toBeNull();
    expect(assistance).toHaveBeenCalledTimes(2);
  });
  it("requires a fresh coordinator review for a changed party or expired permission",async()=>{
    const link={id:"link",outing:"out",title:"Shared stop",meeting:"Arch",checkpoint:3,
      reviewedCheckpoint:3,memberCheckpoint:3,booker:"me",attendees:["me","friend"],consentCount:2,
      myConsent:true,currentState:null,wholePartyApproved:false,meetUntil:card.expires,receipt:null};
    jest.mocked(tripOutingPanel).mockResolvedValue({choices:[],links:[link.id]});
    jest.mocked(getTripInvitableUsers).mockResolvedValue({ok:true,data:{otherFollowers: [], groupMembers:[]}});
    jest.mocked(tripPartyAction).mockResolvedValue(link);
    const proposal={scope:"current",principal:"coordinator",handle:null,meeting:"Arch",
      checkpoint:3,attendees:link.attendees,expiresAt:card.expires};
    jest.mocked(reviewTripCoordinator)
      .mockResolvedValueOnce({...proposal,attendees:["me","previous"]})
      .mockResolvedValue(proposal);
    await render(<TripRoamPanel trip="trip" viewer="me"/>);
    await tap("Review Roam outings for this trip");
    await tap("Review coordinator permission");
    expect(screen.getByText(/You, Traveler/)).toBeTruthy();
    const button="Authorize coordinator and request this party";
    expect(screen.queryByText(button)).toBeNull();
    await tap("Review coordinator permission");
    expect(screen.getByText(button)).toBeTruthy();
    jest.setSystemTime(cutoff);
    await tap(button);
    expect(screen.getByText("Coordinator permission expired")).toBeTruthy();
    expect(dispatchTripRoam).not.toHaveBeenCalled();
  });
  it.each([["lab_ana", /^@lab_ana can submit for/], [null, /^someone whose name isn’t available can submit for/]])(
    "names the coordinator of a permission as the list does, never by an id (handle %s)", async (handle, said) => {
    const link={id:"link",outing:"out",title:"Shared stop",meeting:"Arch",checkpoint:3,
      reviewedCheckpoint:3,memberCheckpoint:3,booker:"me",attendees:["me","friend"],consentCount:2,
      myConsent:true,currentState:null,wholePartyApproved:false,meetUntil:card.expires,receipt:null};
    jest.mocked(tripOutingPanel).mockResolvedValue({choices:[],links:[link.id]});
    jest.mocked(getTripInvitableUsers).mockResolvedValue({ok:true,data:{otherFollowers: [], groupMembers:[]}});
    jest.mocked(tripPartyAction).mockResolvedValue(link);
    jest.mocked(reviewTripCoordinator).mockResolvedValue({scope:"current",principal:"coordinator",handle,meeting:"Arch",
      checkpoint:3,attendees:link.attendees,expiresAt:card.expires});
    await render(<TripRoamPanel trip="trip" viewer="me"/>);
    await tap("Review Roam outings for this trip");
    await tap("Review coordinator permission");
    expect(screen.getByText(said)).toBeTruthy();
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
    expect(screen.getByRole("button", { name: `Apply for 2 places, Arch, offer ends ${dayTime(card.expires)}` })).toBeTruthy();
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
      .mocked(getTripInvitableUsers)
      .mockResolvedValue({ ok: true, data: { otherFollowers: [], groupMembers: [] } });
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
        meetUntil: `${YEAR}-06-01T13:00:00Z`,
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
    open:true,active:true,startsAt:`${YEAR}-06-01T10:00:00Z`,endsAt:`${YEAR}-06-01T11:00:00Z`,
    meetUntil:`${YEAR}-06-01T10:00:00Z`} as Awaited<ReturnType<typeof openOutingDetail>>);
  const view=await render(<OutingDetail />);
  expect(await screen.findByText("Arch")).toBeTruthy();
  expect(openOutingDetail).toHaveBeenCalledWith("public",owner);
  expect(actOnOuting).not.toHaveBeenCalled();
  await view.unmount();
  expect(owner.invalidate).toHaveBeenCalledTimes(1);
});

describe("Outing details lead on", () => {
  const owner = { ownerId: "me", sessionId: "device", isCurrent: () => true, invalidate: jest.fn() };
  const soon = `${YEAR}-06-01T10:00:00Z`;
  const arch = { id: "public", meeting: "Arch", checkpoint: 2, capacity: 6, remaining: 3, open: true, active: true, canRequest: true,
    waitlistEnabled: true, startsAt: soon, endsAt: `${YEAR}-06-01T11:00:00Z`, meetUntil: soon, requestUntil: soon, decisionUntil: soon,
  } as unknown as Awaited<ReturnType<typeof openOutingDetail>>;
  const party = { requestId: "party", party: 2, checkpoint: 1, deadline: soon, state: "approved" };
  beforeEach(() => { jest.mocked(captureMessagingOwnerRequest).mockReturnValue(owner); });

  it("asks for places from the outing itself and reads it again", async () => {
    jest.mocked(openOutingDetail).mockResolvedValueOnce(arch)
      .mockResolvedValue({ ...arch, canRequest: false, mine: { ...party, checkpoint: 2, state: "pending" } } as typeof arch);
    jest.mocked(actOnOuting).mockResolvedValue({ outcome: "pending" });
    await render(<OutingDetail />);
    await screen.findByText("Request places");
    await edit("Party size", "2");
    await tap("Request places");
    expect(actOnOuting).toHaveBeenCalledTimes(1);
    expect(actOnOuting).toHaveBeenCalledWith(arch, { action: "request", party: 2 });
    expect(await screen.findByText("The host received the party request.")).toBeTruthy();
    expect(await screen.findByText("Your party of 2 · pending")).toBeTruthy();
    expect(screen.queryByText("Request places")).toBeNull();
  });

  it("offers the waitlist when the places are too few", async () => {
    jest.mocked(openOutingDetail).mockResolvedValue({ ...arch, remaining: 1 } as typeof arch);
    jest.mocked(actOnOuting).mockResolvedValue({ outcome: "waitlisted" });
    await render(<OutingDetail />);
    await screen.findByText("Request places");
    await edit("Party size", "2");
    await tap("Join waitlist");
    expect(actOnOuting).toHaveBeenCalledWith(expect.objectContaining({ id: "public" }), { action: "waitlist", party: 2 });
  });

  it("lets a party accept the changed meeting that the calendar asks to reconfirm", async () => {
    jest.mocked(openOutingDetail).mockResolvedValue({ ...arch, canRequest: false, mine: party } as typeof arch);
    jest.mocked(actOnOuting).mockResolvedValue({ outcome: "approved" });
    await render(<OutingDetail />);
    expect(await screen.findByText("The meeting details changed after you agreed.")).toBeTruthy();
    await tap("Accept changed meeting");
    expect(actOnOuting).toHaveBeenCalledWith(expect.objectContaining({ checkpoint: 2 }), { action: "accept_move", requestId: "party" });
  });

  it("tells a refusal and keeps the outing on the page", async () => {
    jest.mocked(openOutingDetail).mockResolvedValue(arch);
    jest.mocked(actOnOuting).mockRejectedValue(new Error("Failed to fetch"));
    await render(<OutingDetail />);
    await tapWhenShown("Request places");
    expect(await screen.findByText(/before you try again|connection/i)).toBeTruthy();
    expect(await screen.findByText("Request places")).toBeTruthy();
    // The check of the lost answer says how it went. The page does not go on saying that nobody knows.
    await act(async () => { mockRecovery.onAnswer!(); });
    expect(screen.queryByText(/before you try again|connection/i)).toBeNull();
  });

  it("can be used again when the app was away while the request was on its way", async () => {
    let answer!: (value: { outcome: string }) => void;
    jest.mocked(openOutingDetail).mockResolvedValue(arch);
    jest.mocked(actOnOuting).mockReturnValueOnce(new Promise((done) => { answer = done as typeof answer; }) as ReturnType<typeof actOnOuting>);
    await render(<OutingDetail />);
    await tapWhenShown("Request places");
    await appState("background");
    await act(async () => { answer({ outcome: "pending" }); });
    await appState("active");
    expect(await screen.findByText("Request places")).not.toBeDisabled();
  });

  it("sends a host to Live Plans instead of asking for places", async () => {
    jest.mocked(openOutingDetail).mockResolvedValue({ ...arch, host: true } as typeof arch);
    await render(<OutingDetail />);
    await tapWhenShown("Manage in Live Plans");
    expect(router.push).toHaveBeenCalledWith("/roam/live-plans");
    expect(screen.queryByText("Request places")).toBeNull();
  });
});

it("removes departed travelers from a refreshed outing proposal",async()=>{
  jest.mocked(tripOutingPanel).mockResolvedValue({choices:[{
    stop:"s",title:"Shared stop",version:3,outing:"o",activity:"Walk",meeting:"Arch",checkpoint:4,
    starts_at:`${YEAR}-05-01T01:00:00Z`,ends_at:`${YEAR}-05-01T03:00:00Z`,
  }],links:[]});
  jest.mocked(getTripInvitableUsers)
    .mockResolvedValueOnce({ok:true,data:{otherFollowers: [], groupMembers:[{id:"friend",name:"Alex",handle:"alex",avatarUrl:null}]}})
    .mockResolvedValue({ok:true,data:{otherFollowers: [], groupMembers:[]}});
  await render(<TripRoamPanel trip="trip" viewer="me"/>);
  await tap("Review Roam outings for this trip");
  await tap("Include Alex");
  expect(screen.getByText("Propose for 2")).toBeTruthy();
  await tap("Review Roam outings for this trip");
  expect(screen.queryByText("Propose for 2")).toBeNull();
  await tap("Propose for 1");
  expect(tripPartyAction).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({people:["me"]}));
});

it("offers the people the server lets into an outing, and names nobody it does not",async()=>{
  const choice={stop:"s",title:"Shared stop",version:3,outing:"o",activity:"Walk",meeting:"Arch",checkpoint:4,
    starts_at:`${YEAR}-05-01T01:00:00Z`,ends_at:`${YEAR}-05-01T03:00:00Z`};
  jest.mocked(tripOutingPanel).mockResolvedValue({choices:[choice],links:["link"]});
  // Cam is on the trip and in an earlier party, but across a block: not in groupMembers. Kim shows no real name.
  jest.mocked(getTripInvitableUsers).mockResolvedValue({ok:true,data:{otherFollowers:[{id:"outside",name:"Outside",handle:"out",avatarUrl:null}],
    groupMembers:[{id:"kim",name:null as unknown as string,handle:"kim",avatarUrl:null}]}});
  jest.mocked(tripPartyAction).mockResolvedValue({id:"link",outing:"other",title:"Museum",meeting:"Arch",checkpoint:1,
    reviewedCheckpoint:1,memberCheckpoint:null,booker:"me",attendees:["cam","kim","me"],consentCount:0,myConsent:false,
    currentState:null,wholePartyApproved:false,meetUntil:`${YEAR}-05-01T03:00:00Z`,receipt:null});
  await render(<TripRoamPanel trip="trip" viewer="me"/>);
  await tap("Review Roam outings for this trip");
  expect(getTripInvitableUsers).toHaveBeenCalledWith("trip");
  expect(screen.getAllByText(/^(Include|Remove) /).map(node=>node.props.children)).toEqual(["Include @kim"]);
  expect(screen.getByText(/Traveler, @kim, You\. 0 of 3 confirmed\./)).toBeTruthy();
});

it("calls a recap empty only once it was read",async()=>{
  let read!: (value: Awaited<ReturnType<typeof readRoamRecap>>) => void;
  jest.mocked(groupRecap).mockResolvedValue({items:[]});
  jest.mocked(readRoamRecap).mockReturnValueOnce(new Promise(resolve=>{read=resolve;}));
  await render(<Recap/>);
  expect(screen.getByLabelText("Loading the recap")).toBeTruthy();
  expect(screen.queryByText("No post has been shared with this recap yet.")).toBeNull();
  await act(async()=>{read({items:[],canAttach:false,publicAllowed:false});});
  expect(screen.getByText("No post has been shared with this recap yet.")).toBeTruthy();
  expect(screen.queryByLabelText("Loading the recap")).toBeNull();
});

it("does not open a superseded post or keep public sharing after a recap correction",async()=>{
  const item={id:"row",post:"old",asset:"asset",kind:"image",audience:"group"};
  jest.mocked(groupRecap).mockResolvedValue({items:[]});
  jest.mocked(readRoamRecap)
    .mockResolvedValueOnce({items:[item],canAttach:true,publicAllowed:true})
    .mockResolvedValue({items:[{...item,post:"new"}],canAttach:true,publicAllowed:false});
  jest.mocked(ownedRoamSources).mockResolvedValue({sources:[
    {id:"p",place:"Park",venue:"v",title:"Album",assets:[{id:"x",kind:"image"}]},
  ]});
  await render(<Recap/>);
  await tap("Audience: outing group");
  await tap("Open photo · group");
  expect(router.push).not.toHaveBeenCalled();
  await tap("Add my photos and videos");
  expect(screen.queryByText("Attach photo from Album to public recap")).toBeNull();
  expect(screen.getByText("Attach photo from Album to group recap")).toBeTruthy();
  await tap("Open photo · group");
  expect(router.push).toHaveBeenCalledWith("/post/new");
});

describe("a recap when something beside it cannot be read", () => {
  const item={id:"row",post:"post",asset:"asset",kind:"image",audience:"group"};
  let here=true;
  beforeEach(()=>{
    here=true;
    jest.mocked(captureObservedOwnerSnapshot).mockReturnValue({ownerId:"me",sessionId:"device",isCurrent:()=>here,invalidate:jest.fn()});
    jest.mocked(groupRecap).mockResolvedValue({items:[]});
    jest.mocked(readRoamRecap).mockResolvedValueOnce({items:[item],canAttach:true,publicAllowed:true});
  });
  const refused=(status:number)=>Object.assign(new RoamRefusal("no"),{status});

  it.each([["there is no connection",()=>new TypeError("Failed to fetch")],["the server fails",()=>new Error("")]])(
    "keeps what was read when %s, and says only what failed",async(_what,error)=>{
    jest.mocked(ownedRoamSources).mockRejectedValueOnce(error()).mockResolvedValue({sources:[{id:"p",place:"Park",venue:"v",title:"Album",assets:[{id:"x",kind:"image"}]}]});
    await render(<Recap/>);
    await tap("Add my photos and videos");
    expect(screen.getByText("Your photos and videos could not be loaded. Please try again.")).toBeTruthy();
    expect(screen.getByText("Open photo · group")).toBeTruthy();
    await tap("Add my photos and videos");
    expect(screen.getByText("Attach photo from Album to group recap")).toBeTruthy();
    expect(screen.queryByText("Your photos and videos could not be loaded. Please try again.")).toBeNull();
    jest.mocked(readRoamRecap).mockRejectedValueOnce(error());
    await tap("Open photo · group");
    expect(screen.getByText("This could not be opened. Please try again.")).toBeTruthy();
    expect(screen.getByText("Open photo · group")).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
  });

  it("tells the photos of one post apart",async()=>{
    jest.mocked(ownedRoamSources).mockResolvedValue({sources:[{id:"p",place:"Park",venue:"v",title:"Album",assets:[{id:"x",kind:"image"},{id:"y",kind:"image"}]}]});
    await render(<Recap/>);
    await tap("Add my photos and videos");
    await tap("Attach photo 2 of 2 from Album to group recap");
    expect(attachRoamMedia).toHaveBeenCalledWith("public",expect.any(String),"y","group");
  });

  it.each([401,403,404])("takes the recap away when the server answers %s",async status=>{
    jest.mocked(ownedRoamSources).mockRejectedValueOnce(refused(status));
    await render(<Recap/>);
    await tap("Add my photos and videos");
    expect(screen.getByText(status===401?"Sign in again to see this recap.":"This recap is not open to you right now. Open it again to see how it stands.")).toBeTruthy();
    expect(screen.queryByText("Open photo · group")).toBeNull();
    expect(screen.queryByText("Add my photos and videos")).toBeNull();
  });

  it("takes the recap away when the login ended meanwhile",async()=>{
    jest.mocked(ownedRoamSources).mockImplementationOnce(async()=>{here=false;throw new TypeError("Failed to fetch");});
    await render(<Recap/>);
    await tap("Add my photos and videos");
    expect(screen.queryByText("Open photo · group")).toBeNull();
  });
});

async function appState(value: "background" | "active") {
  await act(async () => {
    for (const [event, listener] of jest.mocked(AppState.addEventListener).mock.calls)
      if (event === "change") (listener as (state: string) => void)(value);
  });
}

it("ignores a Live Plans reply delivered after leaving and returning", async () => {
  type Page = Awaited<ReturnType<typeof openLivePlans>>;
  let finish!: (page: Page) => void;
  jest.mocked(openLivePlans).mockReturnValueOnce(new Promise<Page>(resolve => { finish = resolve; }));
  await render(<LivePlans />);
  await edit("City", "City");
  await tap("Show outings happening now");
  await appState("background");
  await appState("active");
  await act(async () => finish({ cards: [{
    id: "public", card: "old", party: 1, activity: "Walk", place: "Square",
    meeting: "Arch", checkpoint: 2, remaining: 4,
    meetUntil: `${YEAR}-06-01T11:00:00Z`, requestUntil: `${YEAR}-06-01T10:00:00Z`,
  }] }));
  expect(screen.queryByText(/Walk|Square|Arch/)).toBeNull();
  expect(openLivePlans).toHaveBeenCalledTimes(1);
  expect(actOnOuting).not.toHaveBeenCalled();
});

it("retires meeting details and rejects a different outing on return", async () => {
  const owner = { ownerId: "me", sessionId: "device", isCurrent: () => true, invalidate: jest.fn() };
  jest.mocked(captureMessagingOwnerRequest).mockReturnValue(owner);
  const row = { id: "public", meeting: "Arch" } as Awaited<ReturnType<typeof openOutingDetail>>;
  jest.mocked(openOutingDetail).mockResolvedValueOnce(row).mockResolvedValueOnce({ ...row, id: "other" });
  await render(<OutingDetail />);
  expect(await screen.findByText("Arch")).toBeTruthy();
  await appState("background");
  expect(screen.queryByText("Arch")).toBeNull();
  expect(owner.invalidate).toHaveBeenCalledTimes(1);
  await appState("active");
  expect(openOutingDetail).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Outing unavailable.")).toBeTruthy();
});

describe("Changing travelers on a Roam draft", () => {
  const choice = {stop:"stop", title:"Market walk", version:3, outing:"market", activity:"Walk",
    meeting:"North gate", checkpoint:4, starts_at:`${YEAR}-05-04T01:00:00Z`, ends_at:`${YEAR}-05-04T03:00:00Z`};
  const draft = {id:"before", stop:choice.stop, outing:choice.outing, title:choice.title, meeting:choice.meeting,
    checkpoint:4, reviewedCheckpoint:4, memberCheckpoint:null, booker:"me", attendees:["me","earlier"],
    consentCount:2, myConsent:true, currentState:null, wholePartyApproved:false,
    meetUntil:`${YEAR}-05-04T03:00:00Z`, receipt:null};
  beforeEach(() => {
    jest.mocked(getTripInvitableUsers).mockResolvedValue({ok:true,data:{otherFollowers: [], groupMembers:[
      {id:"earlier",name:"Alex",handle:"alex",avatarUrl:null},
      {id:"incoming",name:"Sam",handle:"sam",avatarUrl:null},
    ]}});
    jest.mocked(tripOutingPanel).mockResolvedValue({choices:[choice],links:[draft.id]});
    jest.mocked(tripPartyAction).mockResolvedValue(draft);
  });
  async function open(){
    await render(<TripRoamPanel trip="trip" viewer="me"/>);
    await tap("Review Roam outings for this trip");
    await tap("Include Sam");
  }
  it.each([["joining_closed",/takes nobody else any more/],["party_unavailable",/cannot take a party of this size/],["full",/The outing is full/],["waitlist",/not enough free places for your party/]])("keeps a %s receipt but requires a fresh proposal and fresh consent", async (outcome, words) => {
    jest.mocked(tripOutingPanel).mockResolvedValue({choices:[choice],links:[]});
    await open();
    await tap("Propose for 2");
    const [old, command] = jest.mocked(tripPartyAction).mock.calls.at(-1)!;
    const refused = {...draft,id:old,attendees:["incoming","me"],coordinatorState:"submitted" as const,receipt:{outcome}};
    jest.mocked(tripOutingPanel).mockResolvedValue({choices:[choice],links:[old]});
    jest.mocked(tripPartyAction).mockResolvedValue(refused);
    await tap("Review Roam outings for this trip");
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByText("Roam recorded the party request.")).toBeNull();
    expect(screen.queryByText("Request places for this party")).toBeNull();
    jest.mocked(tripPartyAction).mockRejectedValueOnce(new Error("Reply lost"));
    await tap("Propose for 2");
    const [fresh, retry] = jest.mocked(tripPartyAction).mock.calls.at(-1)!;
    expect(fresh).not.toBe(old);
    expect(retry).toEqual(command);
    await tap("Review Roam outings for this trip");
    await tap("Include Sam");
    const replacement = {...draft,id:fresh,attendees:["incoming","me"],myConsent:false,consentCount:0};
    jest.mocked(tripOutingPanel).mockResolvedValue({choices:[choice],links:[old,fresh]});
    jest.mocked(tripPartyAction).mockImplementation(async id => id === old ? refused : replacement);
    await tap("Propose for 2");
    expect(jest.mocked(tripPartyAction).mock.calls.at(-3)).toEqual([fresh,command]);
    expect(screen.getByText(/0 of 2 confirmed/)).toBeTruthy();
    expect(screen.getByText("Request places for this party")).toBeDisabled();
    expect(screen.queryByText("Propose for 2")).toBeNull();
  });
  it.each(["pending","waitlisted","withdrawn","unknown",""])("keeps a review with outcome %s reserved",async outcome => {
    jest.mocked(tripPartyAction).mockResolvedValue({...draft,receipt:{outcome}});
    await open();
    expect(screen.queryByText("Propose for 2")).toBeNull();
  });
  // A second review at the new checkpoint takes the place the first one needs, and nobody could confirm the first one again.
  it.each([["an approved group", {receipt:{outcome:"pending"}, currentState:"reconfirm", memberCheckpoint:4}], ["a draft", {}]])(
    "after the host moved the meeting, %s confirms its own review and no second one is offered", async (_, sent) => {
      const moved = {...choice, checkpoint:5, meeting:"South gate"};
      const review = {...draft, ...sent, checkpoint:5, reviewedCheckpoint:4, meeting:moved.meeting};
      jest.mocked(tripOutingPanel).mockResolvedValue({choices:[moved],links:[draft.id]});
      jest.mocked(tripPartyAction).mockResolvedValue(review);
      await open();
      expect(screen.queryByText("Propose for 2")).toBeNull();
      expect(screen.getByText(/already has a review for this outing/)).toBeTruthy();
      await tap("Confirm my place at this meeting");
      expect(tripPartyAction).toHaveBeenCalledWith(draft.id, {action:"consent",checkpoint:5});
      expect(jest.mocked(tripPartyAction).mock.calls.some(([, command]) => command.action === "propose")).toBe(false);
    });
  it.each(["withdrawn","expired","closed"])("after a move, a request that is %s does not stop a new proposal", async currentState => {
    jest.mocked(tripOutingPanel).mockResolvedValue({choices:[{...choice,checkpoint:5}],links:[draft.id]});
    jest.mocked(tripPartyAction).mockResolvedValue({...draft,checkpoint:5,receipt:{outcome:"pending"},currentState});
    await open();
    expect(screen.getByText("Propose for 2")).toBeTruthy();
  });
  it("after a move, a review by another traveler does not stop the viewer's own proposal", async () => {
    jest.mocked(tripOutingPanel).mockResolvedValue({choices:[{...choice,checkpoint:5}],links:[draft.id]});
    jest.mocked(tripPartyAction).mockResolvedValue({...draft,checkpoint:5,booker:"earlier"});
    await open();
    expect(screen.getByText("Propose for 2")).toBeTruthy();
  });
  it("names the new travelers, resets confirmation after edits and retries only the same change", async () => {
    await open();
    await tap("Change draft travelers");
    expect(screen.getByText(/New group.*You, Sam/)).toBeTruthy();
    expect(screen.getByText(/Everyone must confirm again/)).toBeTruthy();
    await tap("Include Alex");
    expect(screen.queryByText("Replace draft for 2")).toBeNull();
    await tap("Remove Alex");
    await tap("Change draft travelers");
    jest.mocked(tripPartyAction).mockRejectedValueOnce(new Error("Reply lost"));
    await tap("Replace draft for 2");
    expect(screen.getByText("Reply lost")).toBeTruthy();
    const [id,cmd]=jest.mocked(tripPartyAction).mock.calls.at(-1)!;
    expect(id).not.toBe(draft.id);
    expect(cmd).toEqual({action:"replace_party",previous:draft.id,stop:"stop",version:3,outing:"market",
      checkpoint:4,people:["incoming","me"]});
    await tap("Review Roam outings for this trip");
    await tap("Include Sam");
    await tap("Change draft travelers");
    const fresh={...draft,id,attendees:["incoming","me"],myConsent:false,consentCount:0};
    jest.mocked(tripPartyAction).mockResolvedValue(fresh);
    jest.mocked(tripOutingPanel).mockResolvedValue({choices:[choice],links:[id]});
    await tap("Replace draft for 2");
    expect(jest.mocked(tripPartyAction).mock.calls.at(-2)).toEqual([id,cmd]);
    expect(screen.getByText(/0 of 2 confirmed/)).toBeTruthy();
    expect(screen.getByText("Request places for this party")).toBeDisabled();
    expect(screen.queryByText("Change draft travelers")).toBeNull();
    expect(dispatchTripRoam).not.toHaveBeenCalled();
  });
  it("keeps the original draft when the booker cancels the change", async () => {
    await open();
    await tap("Change draft travelers");
    await tap("Keep current draft");
    expect(screen.queryByText("Replace draft for 2")).toBeNull();
    expect(screen.getByText(/2 of 2 confirmed/)).toBeTruthy();
    expect(tripPartyAction).toHaveBeenCalledTimes(1);
    expect(dispatchTripRoam).not.toHaveBeenCalled();
  });
  it.each([
    ["an existing receipt", {receipt:{outcome:"pending"},currentState:"pending"}],
    ["a completed dispatch", {coordinatorState:"submitted" as const}],
    ["another booker", {booker:"earlier"}],
    ["another stop", {stop:"elsewhere"}],
    ["an earlier checkpoint", {reviewedCheckpoint:3}],
  ] as const)("withholds the replacement button for %s", async (_reason, changes) => {
    jest.mocked(tripPartyAction).mockResolvedValue({...draft,...changes});
    await open();
    expect(screen.queryByText("Change draft travelers")).toBeNull();
    expect(screen.queryByText("Replace draft for 2")).toBeNull();
    expect(tripPartyAction).toHaveBeenCalledTimes(1);
  });
});

describe("Checking a filed offer without applying again", () => {
  const shown = { token: "private-offer", meeting: "Arch", checkpoint: 1, party: 2, expires: "2099-01-02T10:00:00Z" };
  const result = { token: shown.token, party: 2, outcome: "requested", current: "approved" };
  it("checks after a lost reply and a remount without filing twice", async () => {
    jest.mocked(assistance).mockResolvedValueOnce(shown).mockRejectedValueOnce(new Error("lost")).mockResolvedValueOnce(result);
    await render(<NamedOffer />);
    await tap("Review my offer");
    await tap("Apply for 2 places");
    expect(screen.queryByText("Approved for 2 places.")).toBeNull();
    await screen.unmount();
    await render(<NamedOffer />);
    await tap("Check application status");
    expect(screen.getByText("Approved for 2 places.")).toBeTruthy();
    expect(assistance).toHaveBeenLastCalledWith({action:"status",token:shown.token});
    expect(jest.mocked(assistance).mock.calls.filter(([body]) => (body as any).action === "file")).toHaveLength(1);
  });
  it("binds the answer to the party just reviewed even after the card closed", async () => {
    jest.mocked(assistance).mockResolvedValueOnce(shown).mockResolvedValueOnce({ ...result, current: "requested" })
      .mockResolvedValueOnce({ ...result, party: 3 });
    await render(<NamedOffer />);
    await tap("Review my offer");
    await tap("Apply for 2 places");
    expect(screen.getByText("Waiting for host approval for 2 places.")).toBeTruthy();
    await tap("Check application status");
    expect(screen.queryByText("Approved for 3 places.")).toBeNull();
    expect(screen.getByText("This application could not be verified.")).toBeTruthy();
  });
  it("signals a pending check, ignores a duplicate and refuses an answer from before backgrounding", async () => {
    let finish!: (value: typeof result) => void;
    jest.mocked(assistance).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await render(<NamedOffer />);
    await tap("Check application status");
    expect(screen.getByText("Checking application status…")).toBeTruthy();
    await tap("Check application status");
    expect(assistance).toHaveBeenCalledTimes(1);
    await act(async () => {
      for (const [event, listener] of jest.mocked(AppState.addEventListener).mock.calls)
        if (event === "change") (listener as (s: string) => void)("background");
    });
    await act(async () => { finish(result); });
    expect(screen.queryByText("Approved for 2 places.")).toBeNull();
  });
  it.each([
    [{...result, current:"requested"},"Waiting for host approval for 2 places."],
    [{...result, current:"ended"},"This outing has ended."],
    [{...result, current:"reconfirm"},"The meeting changed. Review the outing to reconfirm."],
    [{...result, current:"withdrawn"},"This application was withdrawn."],
    [{...result, token:"different"},"This application could not be verified."],
    [{...result, party:0},"This application could not be verified."],
    [{...result, outcome:"approved"},"This application could not be verified."],
  ] as const)("checks the current party on a reopened offer %j", async (reply, message) => {
    jest.mocked(assistance).mockResolvedValueOnce(reply);
    await render(<NamedOffer />);
    await tap("Check application status");
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByText("Apply for 2 places")).toBeNull();
    expect(assistance).toHaveBeenCalledTimes(1);
  });
  it("rechecks the exact party in the backup panel after losing the filing response", async () => {
    jest.mocked(assistance).mockResolvedValueOnce({early:true,last:true})
      .mockResolvedValueOnce({denials:[{source:"s",denial:"d",party:2,meeting:"Arch",venue:"v"}]})
      .mockResolvedValueOnce({cards:[shown]}).mockRejectedValueOnce(new Error("lost"))
      .mockResolvedValueOnce({...result,party:3}).mockResolvedValueOnce(result);
    await render(<AssistancePanel />);
    await tap("Review backup and last-call offers");
    await tap("Check last-call offers for 2");
    await tap("Apply for 2 places");
    await tap("Check application status");
    expect(screen.getByText("This application could not be verified.")).toBeTruthy();
    await tap("Check application status");
    expect(screen.getByText("Approved for 2 places.")).toBeTruthy();
    expect(assistance).toHaveBeenLastCalledWith({action:"status",token:shown.token});
  });
  describe("the last filing survives leaving the panel", () => {
    const secure = require("expo-secure-store") as { _reset(): void };
    beforeEach(() => { secure._reset(); });
    it("a previous result arriving during a new filing cannot erase the newer receipt", async () => {
      const { rememberFiling, forgetFiling, readFiling } = require("../lastFiling.ts") as typeof import("../lastFiling.ts");
      const newer = { token: "new", party: 2 };
      await rememberFiling("traveller", { token: "previous", party: 1 });
      await Promise.all([forgetFiling("traveller", "previous"), rememberFiling("traveller", newer)]);
      expect(await readFiling("traveller")).toEqual(newer);
      expect(await readFiling("other")).toBeNull();
    });
    const filingLost = () => jest.mocked(assistance).mockResolvedValueOnce({early:true,last:true})
      .mockResolvedValueOnce({denials:[{source:"s",denial:"d",party:2,meeting:"Arch",venue:"v"}]})
      .mockResolvedValueOnce({cards:[shown]}).mockRejectedValueOnce(new Error("lost"));
    const file = async () => {
      await tap("Review backup and last-call offers");
      await tap("Check early backup for 2");
      await tap("Apply for 2 places");
    };
    const appState = (value: string) => act(async () => {
      for (const [event, listener] of [...jest.mocked(AppState.addEventListener).mock.calls])
        if (event === "change") (listener as (s: string) => void)(value);
    });
    it("keeps the status check after the app was in the background", async () => {
      filingLost();
      await render(<LivePlans />);
      await file();
      await appState("background");
      await appState("active");
      jest.mocked(assistance).mockResolvedValueOnce({...result,outcome:"filed",current:"filed"});
      await tap("Check application status");
      expect(assistance).toHaveBeenLastCalledWith({action:"status",token:shown.token});
      expect(screen.getByText("Backup application received for 2 places.")).toBeTruthy();
    });
    it("keeps it after a new mount, still bound to the party that was filed", async () => {
      filingLost();
      await render(<LivePlans />);
      await file();
      await screen.unmount();
      await render(<LivePlans />);
      jest.mocked(assistance).mockResolvedValueOnce({...result,party:3});
      await tap("Check application status");
      expect(screen.getByText("This application could not be verified.")).toBeTruthy();
      expect(jest.mocked(assistance).mock.calls.filter(([body]) => (body as any).action === "file")).toHaveLength(1);
    });
    it("belongs to one account", async () => {
      filingLost();
      await render(<LivePlans />);
      await file();
      mockUser = "someone-else";
      await screen.rerender(<LivePlans />);
      expect(screen.queryByText("Check application status")).toBeNull();
      await screen.unmount();
      await render(<LivePlans />);
      expect(screen.queryByText("Check application status")).toBeNull();
      await screen.unmount();
      mockUser = "me";
      await render(<LivePlans />);
      expect(screen.getByText("Check application status")).toBeTruthy();
    });
    it("is forgotten once the application is over, and kept while it could not be verified", async () => {
      filingLost();
      await render(<LivePlans />);
      await file();
      jest.mocked(assistance).mockResolvedValueOnce({...result,token:"different"});
      await tap("Check application status");
      await screen.unmount();
      await render(<LivePlans />);
      jest.mocked(assistance).mockResolvedValueOnce({...result,outcome:"filed",current:"declined"});
      await tap("Check application status");
      await screen.unmount();
      await render(<LivePlans />);
      expect(screen.queryByText("Check application status")).toBeNull();
    });
  });
  it.each([
    ["declined", "The host did not select this application."],
    ["unavailable", "These places are no longer available."],
  ])("says what a %s backup application means", async (current, message) => {
    jest.mocked(assistance).mockResolvedValueOnce({early:true,last:true})
      .mockResolvedValueOnce({denials:[{source:"s",denial:"d",party:2,meeting:"Arch",venue:"v"}]})
      .mockResolvedValueOnce({cards:[shown]}).mockResolvedValueOnce({...result,outcome:"filed",current:"filed"})
      .mockResolvedValueOnce({token:shown.token,party:2,outcome:"filed",current});
    await render(<AssistancePanel />);
    await tap("Review backup and last-call offers");
    await tap("Check early backup for 2");
    await tap("Apply for 2 places");
    await tap("Check application status");
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryByText("This application could not be verified.")).toBeNull();
  });
});

describe("A party after someone withdrew", () => {
  const until = `${YEAR}-06-01T10:00:00Z`;
  const review: TripPartyReview = { id: "link", outing: "out", title: "Museum", meeting: "Arch", checkpoint: 1,
    reviewedCheckpoint: 1, memberCheckpoint: 1, booker: "me", attendees: ["friend", "me"], consentCount: 1,
    myConsent: true, currentState: "approved", wholePartyApproved: false, heldUntil: until,
    meetUntil: `${YEAR}-06-01T12:00:00Z`, receipt: { outcome: "pending" } };
  async function open(changes: Partial<TripPartyReview>) {
    jest.mocked(tripOutingPanel).mockResolvedValue({ choices: [], links: ["link"] });
    jest.mocked(getTripInvitableUsers).mockResolvedValue({ ok: true, data: { otherFollowers: [], groupMembers: [] } });
    jest.mocked(tripPartyAction).mockResolvedValue({ ...review, ...changes });
    await render(<TripRoamPanel trip="trip" viewer="me" />);
    await tap("Review Roam outings for this trip");
  }
  it("shows how long the places are held", async () => {
    await open({});
    expect(screen.getByText(
      `Someone withdrew. Places are held until ${dayTime(until)}. Everyone in the group has to approve again before then, or the places are released.`,
    )).toBeTruthy();
    expect(screen.getByText(/Your request was sent\. It is now not confirmed\./)).toBeTruthy();
    expect(screen.queryByText(/were released/)).toBeNull();
  });
  it("shows released places and still lets the booker close the request", async () => {
    await open({ currentState: "expired" });
    expect(screen.getByText("Someone withdrew and these places were released.")).toBeTruthy();
    expect(screen.queryByText(/are held until/)).toBeNull();
    jest.mocked(actOnOuting).mockResolvedValue({ outcome: "withdrawn" });
    await tap("Withdraw this party request");
    expect(actOnOuting).toHaveBeenCalledWith({ id: "out", checkpoint: 1 }, { action: "withdraw", requestId: "link" });
  });
  it.each(["ended", "withdrawn"])("does not claim places are held once the request is %s", async currentState => {
    await open({ currentState });
    expect(screen.getByText(new RegExp(`Your request was sent\\. It is now ${currentState}\\.`))).toBeTruthy();
    expect(screen.queryByText(/Someone withdrew/)).toBeNull();
    expect(screen.queryByText("Withdraw this party request")).toBeNull();
  });
  it("lets a guest who is still counted leave without a current approval", async () => {
    await open({ booker: "friend", myConsent: false, stillCounted: true, currentState: "reconfirm", heldUntil: null });
    expect(screen.queryByText("Revoke my consent")).toBeNull();
    await tap("Leave this party");
    expect(tripPartyAction).toHaveBeenCalledWith("link", { action: "revoke" });
  });
  it("offers nothing to leave once the guest is freed", async () => {
    await open({ booker: "friend", myConsent: false, stillCounted: false });
    expect(screen.queryByText("Leave this party")).toBeNull();
    expect(screen.queryByText("Revoke my consent")).toBeNull();
  });
});

describe("Withdrawing from an outing that is no longer shown", () => {
  const startsAt = `${YEAR}-06-01T10:00:00Z`, when = dayTime(startsAt);
  const consent: RoamWithdrawal = { kind: "consent", id: "link", outing: "one", checkpoint: 2, startsAt };
  const request: RoamWithdrawal = { kind: "request", id: "party", outing: "two", checkpoint: 3, startsAt };
  const actual = jest.requireActual<typeof import("../../../services/roamOutings.ts")>("../../../services/roamOutings.ts");
  const answer = (status: number, body: unknown = {}) =>
    ({ ok: status < 400, status, json: async () => body }) as Awaited<ReturnType<typeof fetchOwnedApi>>;

  it("withdraws an approval", async () => {
    jest.mocked(myRoamWithdrawals).mockResolvedValueOnce({ items: [consent] }).mockResolvedValue({ items: [] });
    await render(<WithdrawableRoam />);
    await tap(`Withdraw my approval · ${when}`);
    expect(tripPartyAction).toHaveBeenCalledWith("link", { action: "revoke" });
    expect(actOnOuting).not.toHaveBeenCalled();
    expect(screen.getByText("Your approval was withdrawn.")).toBeTruthy();
    expect(screen.queryByText(/You can withdraw/)).toBeNull();
  });
  it("withdraws a request, and keeps it when the withdrawal did not go through", async () => {
    jest.mocked(myRoamWithdrawals).mockResolvedValue({ items: [request] });
    jest.mocked(actOnOuting).mockRejectedValueOnce(new Error("Reply lost")).mockResolvedValueOnce({ outcome: "withdrawn" });
    await render(<WithdrawableRoam />);
    await tap(`Withdraw this request · ${when}`);
    expect(screen.getByText("Reply lost")).toBeTruthy();
    jest.mocked(myRoamWithdrawals).mockResolvedValue({ items: [] });
    await tap(`Withdraw this request · ${when}`);
    expect(actOnOuting).toHaveBeenLastCalledWith({ id: "two", checkpoint: 3 }, { action: "withdraw", requestId: "party" });
    expect(screen.getByText("Your request was withdrawn.")).toBeTruthy();
    expect(screen.queryByText(`Withdraw this request · ${when}`)).toBeNull();
  });
  it("shows nothing on a server without the list, and a retry when the list could not be read", async () => {
    jest.mocked(myRoamWithdrawals).mockImplementation(actual.myRoamWithdrawals);
    jest.mocked(fetchOwnedApi).mockResolvedValueOnce(answer(404));
    const view = await render(<WithdrawableRoam />);
    expect(view.toJSON()).toBeNull();
    expect(fetchOwnedApi).toHaveBeenCalledWith("/api/roam/my-withdrawals");
    await view.unmount();
    jest.mocked(fetchOwnedApi).mockResolvedValueOnce(answer(500)).mockResolvedValueOnce(answer(200, { items: [consent] }));
    await render(<WithdrawableRoam />);
    await tap("Check for requests I can withdraw");
    expect(screen.getByText(`Withdraw my approval · ${when}`)).toBeTruthy();
    expect(screen.queryByText("Check for requests I can withdraw")).toBeNull();
  });
  it("checks again on return and ignores an older answer that arrives late", async () => {
    let late!: (value: { items: RoamWithdrawal[] }) => void;
    jest.mocked(myRoamWithdrawals)
      .mockReturnValueOnce(new Promise(resolve => { late = resolve; }))
      .mockResolvedValueOnce({ items: [consent] });
    await render(<WithdrawableRoam />);
    await appState("background");
    await appState("active");
    expect(screen.getByText(`Withdraw my approval · ${when}`)).toBeTruthy();
    await act(async () => late({ items: [] }));
    expect(screen.getByText(`Withdraw my approval · ${when}`)).toBeTruthy();
    expect(myRoamWithdrawals).toHaveBeenCalledTimes(2);
  });
  it("sends one withdrawal for two taps in a row", async () => {
    let finish!: (value: TripPartyReview) => void;
    jest.mocked(myRoamWithdrawals).mockResolvedValue({ items: [consent] });
    jest.mocked(tripPartyAction).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await render(<WithdrawableRoam />);
    const button = screen.getByRole("button", { name: `Withdraw my approval · ${when}` });
    await act(async () => {
      fireEvent.press(button);
      fireEvent.press(button);
    });
    expect(tripPartyAction).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: `Withdraw my approval · ${when}` })).toBeDisabled();
    await act(async () => finish({} as TripPartyReview));
    expect(screen.getByRole("button", { name: `Withdraw my approval · ${when}` })).toBeEnabled();
  });
  it("does not read the list again when the withdrawal ends after the screen closed", async () => {
    let finish!: (value: TripPartyReview) => void;
    jest.mocked(myRoamWithdrawals).mockResolvedValue({ items: [consent] });
    jest.mocked(tripPartyAction).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const view = await render(<WithdrawableRoam />);
    await tap(`Withdraw my approval · ${when}`);
    await view.unmount();
    await act(async () => finish({} as TripPartyReview));
    expect(myRoamWithdrawals).toHaveBeenCalledTimes(1);
  });
  it("does not keep an old message after leaving and returning", async () => {
    jest.mocked(myRoamWithdrawals).mockResolvedValueOnce({ items: [consent] }).mockResolvedValue({ items: [] });
    jest.mocked(tripPartyAction).mockRejectedValue(new Error("Reply lost"));
    const view = await render(<WithdrawableRoam />);
    await tap(`Withdraw my approval · ${when}`);
    expect(screen.getByText("Reply lost")).toBeTruthy();
    await appState("background");
    await appState("active");
    expect(view.toJSON()).toBeNull();
  });
  it("starts empty for another user and drops the first user's late list", async () => {
    const { InterruptedRoamActions } = jest.requireActual<typeof import("../InterruptedRoamActions.tsx")>("../InterruptedRoamActions.tsx");
    let late!: (value: { items: RoamWithdrawal[] }) => void;
    jest.mocked(pendingRoamOutings).mockResolvedValue([]);
    jest.mocked(pendingSubmissions).mockResolvedValue([]);
    jest.mocked(myRoamWithdrawals)
      .mockResolvedValueOnce({ items: [consent] })
      .mockReturnValueOnce(new Promise(resolve => { late = resolve; }))
      .mockResolvedValue({ items: [] });
    const view = await render(<InterruptedRoamActions />);
    expect(screen.getByText(`Withdraw my approval · ${when}`)).toBeTruthy();
    await appState("background");
    await appState("active");
    mockUser = "someone-else";
    await view.rerender(<InterruptedRoamActions />);
    expect(view.toJSON()).toBeNull();
    await act(async () => late({ items: [consent] }));
    expect(view.toJSON()).toBeNull();
    expect(myRoamWithdrawals).toHaveBeenCalledTimes(3);
  });
  it("reports an interrupted result when the outing is no longer open, beside what can be withdrawn", async () => {
    const { InterruptedRoamActions } = jest.requireActual<typeof import("../InterruptedRoamActions.tsx")>("../InterruptedRoamActions.tsx");
    jest.mocked(pendingRoamOutings).mockResolvedValue(["abcdefgh-outing"]);
    jest.mocked(pendingSubmissions).mockResolvedValue([]);
    jest.mocked(myRoamWithdrawals).mockResolvedValue({ items: [request] });
    jest.mocked(resolveRoamAction).mockResolvedValue({ receipt: { outcome: "checked_in" }, current: null });
    const onAnswer = jest.fn();
    jest.mocked(resolveRoamAction).mockRejectedValueOnce(new Error("offline"));
    await render(<InterruptedRoamActions onAnswer={onAnswer} />);
    expect(screen.getByText(`Withdraw this request · ${when}`)).toBeTruthy();
    await tap("Check interrupted request");
    expect(screen.getByText(/^There is still no answer\./)).toBeTruthy();
    expect(onAnswer).not.toHaveBeenCalled();
    await tap("Check interrupted request");
    expect(screen.getByText("Your party checked in. This outing is no longer open to you.")).toBeTruthy();
    expect(onAnswer).toHaveBeenCalledTimes(1);
  });
});

describe("a review whose approvals started again (D13-2)", () => {
  const review = {
    id: "link", outing: "o", title: "Museum", meeting: "Arch", checkpoint: 1,
    reviewedCheckpoint: null, memberCheckpoint: null, booker: "friend", attendees: ["friend", "me"], consentCount: 0,
    myConsent: false, currentState: null, wholePartyApproved: false, meetUntil: `${YEAR}-05-01T03:00:00Z`, receipt: null,
  };
  const note = /Approvals given before a Roam update no longer count\. Places are requested only when everyone in this group has confirmed\./;
  async function open(changes: object = {}, panel: object = { approveAgain: ["link"] }) {
    jest.mocked(tripOutingPanel).mockResolvedValue({ choices: [], links: ["link"], ...panel });
    jest.mocked(getTripInvitableUsers).mockResolvedValue({ ok: true, data: { otherFollowers: [], groupMembers: [] } });
    jest.mocked(tripPartyAction).mockReset().mockResolvedValue({ ...review, ...changes } as any);
    await render(<TripRoamPanel trip="trip" viewer="me" />);
    await tap("Review Roam outings for this trip");
  }

  it("says why the approval is gone and offers to confirm, and says it no more afterwards", async () => {
    await open();
    expect(screen.getByRole("alert")).toHaveTextContent(note);
    jest.mocked(tripOutingPanel).mockResolvedValue({ choices: [], links: ["link"], approveAgain: [] });
    jest.mocked(tripPartyAction).mockResolvedValue({ ...review, myConsent: true, reviewedCheckpoint: 1, consentCount: 1 } as any);
    await tap("Confirm my place at this meeting");
    expect(tripPartyAction).toHaveBeenCalledWith("link", { action: "consent", checkpoint: 1 });
    expect(screen.queryByText(note)).toBeNull();
  });

  it("says nothing on an older server, for another review, to somebody who confirmed, or once the request was sent", async () => {
    for (const [changes, panel] of [[{}, {}], [{}, { approveAgain: ["other"] }], [{}, { approveAgain: null }], [{ myConsent: true, reviewedCheckpoint: 1 }],
      [{ receipt: { outcome: "pending" }, currentState: "pending" }], [{ currentState: "pending" }]] as Array<[object, object?]>) {
      await open(changes, panel);
      expect(screen.getByText(/of 2 confirmed/)).toBeTruthy();
      expect(screen.queryByText(note)).toBeNull();
      await screen.unmount();
    }
  });

  it("gives one reason only when the coordinator changed as well", async () => {
    await open({ approvalEndedAt: `${YEAR}-05-01T00:00:00Z` });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.queryByText(note)).toBeNull();
  });
});

describe("a trip whose coordinator changed", () => {
  const cycle = "f1000000-0000-4000-a000-000000000001";
  const review = {
    id: "link", outing: "o", title: "Museum", meeting: "Arch", checkpoint: 1,
    reviewedCheckpoint: 1, memberCheckpoint: null, booker: "friend", attendees: ["friend", "me"], consentCount: 0,
    myConsent: false, currentState: null, wholePartyApproved: false, meetUntil: `${YEAR}-05-01T03:00:00Z`, receipt: null,
    coordinator: { id: "new", handle: "sam_new", expiresAt: `${YEAR}-05-01T02:00:00Z` },
    approvalCycle: cycle, approvalEndedAt: `${YEAR}-05-01T00:00:00Z`,
  };
  const ended = /Your earlier approval ended because the trip’s coordinator, or their permission, changed/;
  async function open(changes: object = {}) {
    jest.mocked(tripOutingPanel).mockResolvedValue({ choices: [], links: ["link"] });
    jest.mocked(getTripInvitableUsers).mockResolvedValue({ ok: true, data: { otherFollowers: [], groupMembers: [{ id: "new", name: "Sam", handle: "sam_new", avatarUrl: null }] } });
    jest.mocked(tripPartyAction).mockReset().mockResolvedValue({ ...review, ...changes });
    await render(<TripRoamPanel trip="trip" viewer="me" />);
    await tap("Review Roam outings for this trip");
  }

  it("names the new coordinator, says why the approval ended, and confirms the arrangement on screen", async () => {
    await open();
    expect(screen.getByText(/Coordinator: Sam \(@sam_new\)\. They can request places once everyone has confirmed/)).toBeTruthy();
    expect(screen.getByText(ended)).toBeTruthy();
    await tap("Confirm my place at this meeting");
    expect(tripPartyAction).toHaveBeenCalledWith("link", { action: "consent", checkpoint: 1, cycle });
  });

  it("names a coordinator who is not a trip member, and says when there is none", async () => {
    await open({ coordinator: { id: "x", handle: "outside", expiresAt: `${YEAR}-05-01T02:00:00Z` } });
    expect(screen.getByText(/Coordinator: @outside\./)).toBeTruthy();
    await screen.unmount();
    await open({ coordinator: null });
    expect(screen.getByText("This trip has no coordinator who can request places right now.")).toBeTruthy();
    expect(screen.getByText(ended)).toBeTruthy();
  });

  it("explains nothing to somebody whose approval stands, or once the request was sent", async () => {
    await open({ approvalEndedAt: null, myConsent: true, consentCount: 1 });
    expect(screen.queryByText(ended)).toBeNull();
    expect(screen.getByText(/Coordinator: Sam/)).toBeTruthy();
    await screen.unmount();
    await open({ approvalEndedAt: null, myConsent: true, receipt: { outcome: "pending" }, currentState: "pending" });
    expect(screen.queryByText(/Coordinator:/)).toBeNull();
  });

  it("claims nothing about the coordinator, and sends no cycle, when the server does not report them", async () => {
    await open({ coordinator: undefined, approvalCycle: undefined, approvalEndedAt: undefined });
    expect(screen.queryByText(/coordinator/i)).toBeNull();
    await tap("Confirm my place at this meeting");
    expect(tripPartyAction).toHaveBeenCalledWith("link", { action: "consent", checkpoint: 1 });
  });

  it("tells a member whose approval arrived too late to look again", async () => {
    const actual = jest.requireActual("../../../services/roamOutings.ts") as typeof import("../../../services/roamOutings.ts");
    jest.mocked(fetchOwnedApi).mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: "coordinator_changed" }) } as any);
    await expect(actual.tripPartyAction("link", { action: "consent", checkpoint: 1, cycle }))
      .rejects.toThrow("The coordinator changed before your approval arrived. Review the outing again, then confirm.");
  });

  it("tells a host whose change met a busy outing that nothing was changed", async () => {
    const actual = jest.requireActual("../../../services/roamOutings.ts") as typeof import("../../../services/roamOutings.ts");
    jest.mocked(fetchOwnedApi).mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: "outing_busy" }) } as any);
    await expect(actual.updateCohost("outing", { id: "invite", checkpoint: 1, action: "accept" }))
      .rejects.toThrow("Somebody else is using this outing right now. Nothing was changed. Try again in a moment.");
  });
});
