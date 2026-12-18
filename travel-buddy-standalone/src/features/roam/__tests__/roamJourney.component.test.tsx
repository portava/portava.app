import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AppState } from "react-native";
import { AssistancePanel } from "../AssistedOffers.tsx";
import LivePlans from "../../../../app/roam/live-plans.tsx";
import OutingDetail from "../../../../app/roam/outing/[id].tsx";
import { captureMessagingOwnerRequest } from "../../../services/messagingOwnerRequest.ts";
import Recap from "../../../../app/roam/recap/[id].tsx";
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
  readRoamRecap,
  groupRecap,
  ownedRoamSources,
  findRoamVenues,
  updateCohost,
  cohostInvites,
  searchRoamMedia,
  openLivePlans,
  openUpcomingPlans,
  myLivePlans,
  tripOutingPanel,
  tripPartyAction,
  reviewTripCoordinator,
  dispatchTripRoam,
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
  tripOutingPanel: jest.fn(),
  tripPartyAction: jest.fn(),
  reviewTripCoordinator: jest.fn(),
  dispatchTripRoam: jest.fn(),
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
it.each([false, true])("requires an explicit review before an upcoming action (waitlist %s)", async (waitlist) => {
  const card = {
    id: "future", place: "Park", activity: "Walk", meeting: "Gate", checkpoint: 3, upcoming: true,
    waitlist, remaining: waitlist ? 1 : 4, party: 2, card: "scheduled-token",
    startsAt: "2040-06-01T10:00:00Z", meetUntil: "2040-06-01T10:15:00Z", requestUntil: "2040-06-01T09:50:00Z",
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
  expect(screen.getByText(/Starts .*places available/)).toBeTruthy();
  await tap(waitlist ? "Join waitlist for 2" : "Request 2 places");
  expect(actOnOuting).toHaveBeenCalledWith(card, {
    action: waitlist ? "waitlist" : "request", party: 2, card: card.card,
  });
});

it("clears a public card on party edit and requires a second tap on a newly reviewed selection", async () => {
  const card = {
    id: "public",
    place: "Square",
    activity: "Walk",
    meeting: "Arch",
    checkpoint: 2,
    meetUntil: "2040-06-01T10:00:00Z",
    requestUntil: "2040-06-01T09:59:00Z",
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
  const choices = [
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
  ];
  jest.mocked(tripOutingPanel).mockResolvedValue({ choices, links: [] });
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
    meetUntil: "2040-05-01T03:00:00Z", receipt: null,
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
  jest.mocked(getTripMembers).mockResolvedValue({ ok: true, data: { members: [] } });
  jest.mocked(tripPartyAction).mockResolvedValue({
    id: "link", outing: "o", title: "Museum", meeting: "Arch", checkpoint: 1,
    reviewedCheckpoint: 1, memberCheckpoint: 1, booker: "me", attendees: ["me"],
    consentCount: 0, myConsent: false, currentState, wholePartyApproved: false,
    meetUntil: "2040-05-01T03:00:00Z", receipt: {outcome:"pending"},
  });
  await render(<TripRoamPanel trip="trip" viewer="me" />);
  await tap("Review Roam outings for this trip");
  expect(screen.getByText(/Request receipt: pending/)).toBeTruthy();
  expect(screen.queryByText("Confirm my place at this meeting")).toBeNull();
  expect(screen.queryByText("Review coordinator permission")).toBeNull();
  expect(screen.queryByText("Request places for this party")).toBeNull();
  expect(screen.getByText("Withdraw coordinator permission")).toBeTruthy();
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
      await tap("Request 1 places");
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
    jest.mocked(getTripMembers).mockResolvedValue({ok:true,data:{members:[]}});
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

it("removes departed travelers from a refreshed outing proposal",async()=>{
  jest.mocked(tripOutingPanel).mockResolvedValue({choices:[{
    stop:"s",title:"Shared stop",version:3,outing:"o",activity:"Walk",meeting:"Arch",checkpoint:4,
    starts_at:"2040-05-01T01:00:00Z",ends_at:"2040-05-01T03:00:00Z",
  }],links:[]});
  jest.mocked(getTripMembers)
    .mockResolvedValueOnce({ok:true,data:{members:[{id:"friend",name:"Alex",handle:"alex",avatarUrl:null}]}})
    .mockResolvedValue({ok:true,data:{members:[]}});
  await render(<TripRoamPanel trip="trip" viewer="me"/>);
  await tap("Review Roam outings for this trip");
  await tap("Include Alex");
  expect(screen.getByText("Propose for 2")).toBeTruthy();
  await tap("Review Roam outings for this trip");
  expect(screen.queryByText("Propose for 2")).toBeNull();
  await tap("Propose for 1");
  expect(tripPartyAction).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({people:["me"]}));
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
  await tap("Open image · group");
  expect(router.push).not.toHaveBeenCalled();
  await tap("Choose my media to contribute");
  expect(screen.queryByText("Attach image from Album to public recap")).toBeNull();
  expect(screen.getByText("Attach image from Album to group recap")).toBeTruthy();
  await tap("Open image · group");
  expect(router.push).toHaveBeenCalledWith("/post/new");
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
    meetUntil: "2040-06-01T11:00:00Z", requestUntil: "2040-06-01T10:00:00Z",
  }] }));
  expect(screen.queryByText("Walk · Square")).toBeNull();
  expect(openLivePlans).toHaveBeenCalledTimes(1);
  expect(actOnOuting).not.toHaveBeenCalled();
});

it("retires meeting details and rejects a different outing on return", async () => {
  const owner = { ownerId: "me", sessionId: "device", isCurrent: () => true, invalidate: jest.fn() };
  jest.mocked(captureMessagingOwnerRequest).mockReturnValue(owner);
  const row = { id: "public", meeting: "Arch" } as Awaited<ReturnType<typeof openOutingDetail>>;
  jest.mocked(openOutingDetail).mockResolvedValueOnce(row).mockResolvedValueOnce({ ...row, id: "other" });
  await render(<OutingDetail />);
  expect(await screen.findByText("Meeting place · Arch")).toBeTruthy();
  await appState("background");
  expect(screen.queryByText("Meeting place · Arch")).toBeNull();
  expect(owner.invalidate).toHaveBeenCalledTimes(1);
  await appState("active");
  expect(openOutingDetail).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Outing unavailable.")).toBeTruthy();
});

describe("Changing travelers on a Roam draft", () => {
  const choice = {stop:"stop", title:"Market walk", version:3, outing:"market", activity:"Walk",
    meeting:"North gate", checkpoint:4, starts_at:"2040-05-04T01:00:00Z", ends_at:"2040-05-04T03:00:00Z"};
  const draft = {id:"before", stop:choice.stop, outing:choice.outing, title:choice.title, meeting:choice.meeting,
    checkpoint:4, reviewedCheckpoint:4, memberCheckpoint:null, booker:"me", attendees:["me","earlier"],
    consentCount:2, myConsent:true, currentState:null, wholePartyApproved:false,
    meetUntil:"2040-05-04T03:00:00Z", receipt:null};
  beforeEach(() => {
    jest.mocked(getTripMembers).mockResolvedValue({ok:true,data:{members:[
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
  it.each(["joining_closed","party_unavailable","full","waitlist"])("keeps a %s receipt but requires a fresh proposal and fresh consent", async outcome => {
    jest.mocked(tripOutingPanel).mockResolvedValue({choices:[choice],links:[]});
    await open();
    await tap("Propose for 2");
    const [old, command] = jest.mocked(tripPartyAction).mock.calls.at(-1)!;
    const refused = {...draft,id:old,attendees:["incoming","me"],coordinatorState:"submitted" as const,receipt:{outcome}};
    jest.mocked(tripOutingPanel).mockResolvedValue({choices:[choice],links:[old]});
    jest.mocked(tripPartyAction).mockResolvedValue(refused);
    await tap("Review Roam outings for this trip");
    expect(screen.getByText(new RegExp("Request receipt: " + outcome))).toBeTruthy();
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
});
