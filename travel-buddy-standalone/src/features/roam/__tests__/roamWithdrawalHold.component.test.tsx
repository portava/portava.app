// The calendar, the outing page and a switched-off Live Plans after someone in a group withdrew. Only the
// network, the session and the router are replaced: the service, the saved
// action keys and the withdrawal list are the real ones.
import React from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import Calendar from "../../../../app/roam/calendar.tsx";
import LivePlans from "../../../../app/roam/live-plans.tsx";
import Detail from "../../../../app/roam/outing/[id].tsx";
import { fetchOwnedApi } from "../../../services/ownedApiRequest.ts";
import { dayTime } from "../../../lib/dateTime/dayTime.ts";

let mockUser: string | null = "pat";
let mockFlags: string[] = [];
const mockOwner = () => {
  let valid = true;
  return { ownerId: mockUser, sessionId: "fixture", isCurrent: () => valid, invalidate: () => { valid = false; } };
};
jest.mock("expo-router", () => ({
  ...jest.requireActual("expo-router"),
  useLocalSearchParams: () => ({ id: "lake" }),
}));
jest.mock("../../../context/SessionContext", () => ({
  ...jest.requireActual("../../../context/SessionContext"),
  useSession: () => ({ userId: mockUser }),
}));
jest.mock("../../../context/FeatureFlagsContext", () => ({
  ...jest.requireActual("../../../context/FeatureFlagsContext"),
  useFeatureFlags: () => ({ isEnabled: (flag: string) => mockFlags.includes(flag) }),
}));
jest.mock("../../../services/messagingOwnerRequest", () => ({
  ...jest.requireActual("../../../services/messagingOwnerRequest"),
  captureMessagingOwnerRequest: () => mockOwner(),
}));
jest.mock("../../../services/observedOwnerSnapshot.ts", () => ({
  ...jest.requireActual("../../../services/observedOwnerSnapshot.ts"),
  captureObservedOwnerSnapshot: () => mockOwner(),
}));
jest.mock("../../../services/ownedApiRequest", () => ({
  ...jest.requireActual("../../../services/ownedApiRequest"),
  fetchOwnedApi: jest.fn(),
}));

type Reply = { status: number; body?: unknown } | Error | Promise<{ status: number; body?: unknown }>;
/** One answer per path and action. The last answer of a list repeats. */
const server: Record<string, Reply[]> = {};
const sent: { path: string; body?: Record<string, unknown> }[] = [];
const count = (key: string) => sent.filter(call => call.path + (call.body?.action ? " " + call.body.action : "") === key).length;
const ok = (body: unknown) => ({ status: 200, body });

const LIST = "/api/roam/calendar list";
const DETAIL = "/api/roam/outings/lake?planningOpen=1";
const ACT = "/api/roam/outings/lake/actions withdraw";
const HIDDEN = "/api/roam/my-withdrawals";
const now = Date.parse("2040-01-02T08:00:00Z");
const until = "2040-01-02T08:00:30.000Z"; // before the calendar's own refresh after 60 seconds
const startsAt = "2040-01-02T10:00:00Z", when = dayTime(startsAt);
const held = `Someone withdrew. Places are held until ${dayTime(until)}. Everyone in the group has to approve again before then, or the places are released.`;
const passed = "Someone withdrew and the time to approve again has passed. Refresh to check these places.";
const incomplete = "Not confirmed. Your group's approval is not complete or no longer counts. See your trip, or withdraw.";
const released = "Someone withdrew and these places were released.";
const lost = "The answer was lost, so we do not know if this was withdrawn. Check before trying again.";
const withdraw = `Withdraw this request · ${when}`;

const entry = { id: "lake", meeting: "Lake", startsAt, endsAt: "2040-01-02T12:00:00Z", status: "upcoming",
  membership: "approved", party: 2, confirmed: true, needsReconfirm: false, checkpoint: 1, acceptedCheckpoint: 1 };
const mine = { requestId: "party", party: 2, checkpoint: 1, deadline: until, state: "approved" };
const outing = { id: "lake", meeting: "Lake", startsAt, endsAt: "2040-01-02T12:00:00Z", meetUntil: "2040-01-02T11:00:00Z",
  checkpoint: 1, active: true, open: true, remaining: 2, mine };
const consent = { kind: "consent", id: "link", outing: "lake", checkpoint: 1, startsAt };
const REVOKE = "/api/roam/trip-links/link revoke";

let appState: (value: string) => void;
async function press(text: string) {
  await act(async () => { fireEvent.press(screen.getByText(text)); });
}
async function pass(ms: number) {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
}
async function calendar(...items: unknown[]) {
  server[LIST] = [ok({ items })];
  await render(<Calendar />);
}
const money = () => screen.queryAllByText(/refund|payment/i).map(node => String([node.props.children].flat().join("")));

beforeEach(async () => {
  jest.useFakeTimers({ now });
  await AsyncStorage.clear();
  for (const key of Object.keys(server)) delete server[key];
  sent.length = 0;
  mockUser = "pat";
  mockFlags = ["shared_moments_enabled", "roam_public_live_plans_enabled"];
  server[HIDDEN] = [ok({ items: [] })];
  const listeners = new Set<(value: string) => void>();
  jest.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    listeners.add(listener as (value: string) => void);
    return { remove: () => { listeners.delete(listener as (value: string) => void); } } as never;
  });
  appState = value => [...listeners].forEach(listener => listener(value));
  jest.mocked(fetchOwnedApi).mockImplementation(async (path, options) => {
    const body = options?.body as Record<string, unknown> | undefined;
    sent.push({ path, body });
    const key = path + (body?.action ? " " + body.action : "");
    const queue = server[key];
    if (!queue?.length) throw new Error("No answer prepared for " + key);
    const reply = await (queue.length > 1 ? queue.shift()! : queue[0]!);
    if (reply instanceof Error) throw reply;
    return { ok: reply.status < 400, status: reply.status, json: async () => reply.body };
  });
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

describe("Roam calendar", () => {
  it("reads an older server exactly as before", async () => {
    await calendar(entry,
      { ...entry, id: "b", confirmed: false, needsReconfirm: true, membership: "reconfirm", checkpoint: 2 },
      { ...entry, id: "c", confirmed: false, membership: null, party: null, acceptedCheckpoint: null },
      { ...entry, id: "d", confirmed: false, membership: "checked_in" },
      { ...entry, id: "e", status: "ended" });
    expect(screen.getAllByText("Confirmed")).toHaveLength(1);
    expect(screen.getByText("Meeting changed · Reconfirm before going")).toBeTruthy();
    expect(screen.getByText("Saved · No booking")).toBeTruthy();
    expect(screen.getByText("checked in")).toBeTruthy();
    expect(screen.getByText("Ended")).toBeTruthy();
    expect(screen.getAllByText("The meeting details changed after you agreed.")).toHaveLength(1);
    expect(screen.getAllByText("Party of 2")).toHaveLength(4);
    expect(screen.queryByText(/withdrew|approve again|someone else|could not be read/)).toBeNull();
  });
  it.each([true, false])("shows held places with the limit, never Confirmed (server says confirmed: %s)", async confirmed => {
    await calendar({ ...entry, confirmed, heldUntil: until, needsPartyReview: true });
    expect(screen.getByText(held)).toBeTruthy();
    expect(screen.queryByText("Confirmed")).toBeNull();
    expect(screen.queryByText("approved")).toBeNull();
  });
  it.each([true, false])("says the group's approval does not count, without asking for it, never Confirmed (server says confirmed: %s)", async confirmed => {
    await calendar({ ...entry, confirmed, heldUntil: null, needsPartyReview: true });
    expect(screen.getByText(incomplete)).toBeTruthy();
    expect(screen.queryByText(/Confirmed|approve again/)).toBeNull();
  });
  // A guest who left after check-in, an edited stop and a block all give this same answer.
  it.each([true, false])("keeps a party that is already there checked in (server says confirmed: %s)", async confirmed => {
    await calendar({ ...entry, membership: "checked_in", confirmed, heldUntil: null, needsPartyReview: true });
    expect(screen.getByText("Checked in · Something changed for your group. See your trip.")).toBeTruthy();
    expect(screen.queryByText(/onfirmed|approv|withdrew|left/)).toBeNull();
  });
  it("offers what can be withdrawn, and reads the calendar again afterwards", async () => {
    server[HIDDEN] = [ok({ items: [{ ...consent, kind: "request", id: "party" }] }), ok({ items: [] })];
    server[ACT] = [ok({ outcome: "withdrawn" })];
    await calendar({ ...entry, confirmed: false, needsPartyReview: true });
    await press(withdraw);
    expect(count(ACT)).toBe(1);
    expect(screen.getByText("Your request was withdrawn.")).toBeTruthy();
    expect(count(LIST)).toBe(2);
  });
  it("says both that the meeting changed and that the group's approval does not count", async () => {
    await calendar({ ...entry, confirmed: false, membership: "reconfirm", needsReconfirm: true, needsPartyReview: true });
    expect(screen.getByText("Meeting changed · " + incomplete)).toBeTruthy();
  });
  it("shows a guest as joining with someone else", async () => {
    await calendar({ ...entry, membership: null, confirmed: false, guestInParty: true });
    expect(screen.getByText("Joining with someone else, who made the request. See your trip for the current status.")).toBeTruthy();
    // The server does not tell a guest how the booking stands, so the screen does not either.
    expect(screen.queryByText(/No booking|onfirmed|approved|withdrew/)).toBeNull();
  });
  it("shows a guest the hold on the group's places", async () => {
    await calendar({ ...entry, membership: null, confirmed: true, guestInParty: true, heldUntil: until });
    expect(screen.getByText(held)).toBeTruthy();
    expect(screen.getByText(/Joining with someone else/)).toBeTruthy();
    expect(screen.queryByText("Confirmed")).toBeNull();
  });
  it("stops saying the places are held when the time passes, and reads again", async () => {
    await calendar({ ...entry, heldUntil: until });
    server[LIST] = [ok({ items: [{ ...entry, membership: "expired", confirmed: false, heldUntil: until }] })];
    await pass(29_000);
    expect(screen.getByText(held)).toBeTruthy();
    expect(count(LIST)).toBe(1);
    await pass(1_500);
    expect(count(LIST)).toBe(2);
    expect(screen.getByText(released)).toBeTruthy();
    expect(screen.queryByText(/are held until/)).toBeNull();
    await pass(5_000);
    expect(count(LIST)).toBe(2);
  });
  it("makes no claim when the time has passed here but the server still reports the hold, and does not read in a loop", async () => {
    await calendar({ ...entry, heldUntil: "2040-01-02T07:59:00Z" });
    expect(screen.getByText(passed)).toBeTruthy();
    expect(screen.queryByText(/are held until|Confirmed/)).toBeNull();
    await pass(20_000);
    expect(count(LIST)).toBe(1);
  });
  it("makes no claim when the reading after the lapse fails", async () => {
    await calendar({ ...entry, heldUntil: until });
    server[LIST] = [new Error("offline")];
    await pass(30_500);
    expect(screen.getByText("Could not verify your calendar. Refresh to try again.")).toBeTruthy();
    expect(screen.queryByText(/are held until|Confirmed/)).toBeNull();
  });
  it.each(["withdrawn", "ended", "closed"])("shows no hold or review once the request is %s", async membership => {
    await calendar({ ...entry, membership, confirmed: false, heldUntil: until, needsPartyReview: true });
    expect(screen.getByText(membership)).toBeTruthy();
    expect(screen.queryByText(/Someone withdrew|approve again/)).toBeNull();
  });
  it("shows only Ended once the outing is over", async () => {
    await calendar({ ...entry, status: "ended", heldUntil: until, needsPartyReview: true, guestInParty: true });
    expect(screen.getByText("Ended")).toBeTruthy();
    expect(screen.queryByText(/Someone withdrew|approve again|someone else/)).toBeNull();
  });
  it("says expired when the reading after a lapse no longer carries the hold", async () => {
    await calendar({ ...entry, confirmed: false, heldUntil: until, needsPartyReview: true });
    server[LIST] = [ok({ items: [{ ...entry, membership: "expired", confirmed: false, heldUntil: null, needsPartyReview: false }] })];
    await pass(30_500);
    expect(screen.getByText("expired")).toBeTruthy();
    expect(screen.queryByText(/Someone withdrew|Confirmed/)).toBeNull();
  });
  it.each([["a word", "soon"], ["a number", 12], ["an object", { at: until }], ["true", true]])(
    "does not crash or say Confirmed when the hold time is %s", async (_name, heldUntil) => {
      await calendar({ ...entry, heldUntil });
      expect(screen.getByText("Someone withdrew. These places may be on hold. Refresh to check.")).toBeTruthy();
      expect(screen.queryByText("Confirmed")).toBeNull();
    });
  it("survives bad values in any field and keeps the other outings", async () => {
    await calendar({ ...entry, needsPartyReview: "yes" },
      { id: "bad", meeting: { name: "x" }, startsAt: 5, endsAt: null, status: 1, membership: ["x"], party: {}, confirmed: "yes", guestInParty: 1 },
      null, "x", { meeting: "No id" }, { ...entry, id: "good", meeting: "Pier" });
    expect(screen.getByText(incomplete)).toBeTruthy();
    expect(screen.getByText("Meeting place not available")).toBeTruthy();
    expect(screen.getByText("Start time not available")).toBeTruthy();
    expect(screen.getByText("Pier")).toBeTruthy();
    expect(screen.getAllByText("Confirmed")).toHaveLength(1);
    expect(screen.getByText("Some saved outings could not be read. Refresh to try again.")).toBeTruthy();
  });
});

describe("Outing page", () => {
  async function detail(...answers: Reply[]) {
    server[DETAIL] = answers;
    await render(<Detail />);
  }
  it("shows the viewer's held party and withdraws it once for two presses", async () => {
    let finish!: (value: { status: number; body: unknown }) => void;
    await detail(ok({ ...outing, mine: { ...mine, heldUntil: until } }));
    expect(screen.getByText(held)).toBeTruthy();
    expect(screen.getByText("Your party of 2 · not confirmed")).toBeTruthy();
    server[ACT] = [new Promise(resolve => { finish = resolve; })];
    server[DETAIL] = [ok({ ...outing, mine: { ...mine, state: "withdrawn" } })];
    const button = screen.getByRole("button", { name: withdraw });
    await act(async () => { fireEvent.press(button); fireEvent.press(button); });
    expect(count(ACT)).toBe(1);
    expect(sent.find(call => call.body?.action === "withdraw")?.body).toMatchObject({ requestId: "party", checkpoint: 1 });
    await act(async () => finish(ok({ outcome: "withdrawn" })));
    expect(screen.getByText("Your request was withdrawn.")).toBeTruthy();
    expect(screen.getByText("Your party of 2 · withdrawn")).toBeTruthy();
    expect(screen.queryByText(withdraw)).toBeNull();
    expect(screen.queryByText(held)).toBeNull();
  });
  it("shows an approved party on an older server without a hold", async () => {
    await detail(ok(outing));
    server[HIDDEN] = [{ status: 404 }];
    expect(screen.getByText("Your party of 2 · approved")).toBeTruthy();
    expect(screen.queryByText(/Someone withdrew/)).toBeNull();
    expect(screen.getByText(withdraw)).toBeTruthy();
  });
  it("offers no withdrawal to someone without a request", async () => {
    await detail(ok({ ...outing, mine: null }));
    expect(screen.getByText("Meeting place · Lake")).toBeTruthy();
    expect(screen.queryByText(/Withdraw|Your party/)).toBeNull();
  });
  it("reads again when the hold lapses while the page is open, and the booker can still close the request", async () => {
    await detail(ok({ ...outing, mine: { ...mine, heldUntil: until } }));
    server[DETAIL] = [ok({ ...outing, mine: { ...mine, state: "expired", heldUntil: until } })];
    await pass(30_500);
    expect(count(DETAIL)).toBe(2);
    expect(screen.getByText(released)).toBeTruthy();
    expect(screen.queryByText(held)).toBeNull();
    expect(screen.getByText(withdraw)).toBeTruthy();
  });
  it("makes no claim about the hold after coming back from the background past its end", async () => {
    await detail(ok({ ...outing, mine: { ...mine, heldUntil: until } }));
    await act(async () => appState("background"));
    jest.setSystemTime(now + 40_000);
    server[DETAIL] = [new Error("offline")];
    await act(async () => appState("active"));
    expect(screen.queryByText(/are held until/)).toBeNull();
    expect(screen.getByText("Outing unavailable.")).toBeTruthy();
    server[DETAIL] = [ok(outing)];
    await press("Refresh outing");
    expect(screen.getByText("Your party of 2 · approved")).toBeTruthy();
  });
  it("keeps withdrawal reachable when the outing is hidden or blocked", async () => {
    server[HIDDEN] = [ok({ items: [consent] }), ok({ items: [] })];
    server[REVOKE] = [ok({ id: "link", myConsent: false, revoked: true })];
    await detail({ status: 404 });
    expect(screen.getByText("Outing unavailable.")).toBeTruthy();
    await press(`Withdraw my approval · ${when}`);
    expect(count(REVOKE)).toBe(1);
    expect(screen.getByText("Your approval was withdrawn.")).toBeTruthy();
    expect(screen.queryByText(`Withdraw my approval · ${when}`)).toBeNull();
  });
  it("keeps what else can be withdrawn on the page of an ended outing", async () => {
    server[HIDDEN] = [ok({ items: [{ ...consent, outing: "other" }] })];
    await detail(ok({ ...outing, active: false, mine: { ...mine, state: "ended" } }));
    expect(screen.getByText("Your party of 2 · ended")).toBeTruthy();
    expect(screen.queryByText(withdraw)).toBeNull();
    expect(screen.getByText(`Withdraw my approval · ${when}`)).toBeTruthy();
  });
  it("shows a request once when both the page and the list have it", async () => {
    server[HIDDEN] = [ok({ items: [{ kind: "request", id: "party", outing: "lake", checkpoint: 1, startsAt }] })];
    await detail(ok(outing));
    expect(screen.getAllByText(withdraw)).toHaveLength(1);
    expect(screen.queryByText("You can withdraw from these.")).toBeNull();
  });
  it("does not say the open outing is closed when only its trip changed", async () => {
    server[HIDDEN] = [ok({ items: [consent] })];
    await detail(ok({ ...outing, mine: null }));
    expect(screen.getByText("2 places available")).toBeTruthy();
    expect(screen.getByText("You can withdraw from these.")).toBeTruthy();
    expect(screen.queryByText(/no longer open/)).toBeNull();
  });
  it("says what withdrawing does to the places: an approval, a request, and a request whose places are gone", async () => {
    const approval = "Withdrawing your approval frees you at once. Places that are approved and not checked in yet are then held for a short time, and released unless everyone approves again.";
    const request = "Withdrawing a request gives up its places.";
    const closing = "The places of this request are already released. Withdrawing closes it.";
    const money = " This does not confirm a refund or a cancelled payment.";
    server[HIDDEN] = [ok({ items: [consent] })];
    await detail(ok({ ...outing, mine: null }));
    expect(screen.getByText(approval + money)).toBeTruthy();
    server[HIDDEN] = [ok({ items: [] })];
    server[DETAIL] = [ok({ ...outing, mine: { ...mine, state: "expired", heldUntil: until } })];
    await act(async () => appState("background"));
    await act(async () => appState("active"));
    expect(screen.getByText(released)).toBeTruthy();
    expect(screen.getByText(closing + money)).toBeTruthy();
    expect(screen.queryByText(/gives up/)).toBeNull();
    server[HIDDEN] = [ok({ items: [{ ...consent, id: "other" }] })];
    server[DETAIL] = [ok(outing)];
    await act(async () => appState("background"));
    await act(async () => appState("active"));
    expect(screen.getByText(request + " " + approval + money)).toBeTruthy();
  });
  it.each([["no reply", new Error("Request timed out. Try again.")], ["a server error", { status: 500 }]])(
    "says the result is not known after %s, and offers the check that reads it", async (_name, reply) => {
      await detail(ok(outing));
      server[ACT] = [reply];
      await press(withdraw);
      expect(screen.getByText(lost)).toBeTruthy();
      expect(screen.queryByText(/was withdrawn\.$|timed out/)).toBeNull();
      // The request is not sent a second time under a new key.
      await press(withdraw);
      expect(count(ACT)).toBe(1);
      const key = sent.find(call => call.body?.action === "withdraw")!.body!.key;
      const resolve = `/api/roam/outings/lake/receipts/${key}/resolve`;
      server[resolve] = [ok({ receipt: { outcome: "withdrawn" }, current: { ...outing, mine: { ...mine, state: "withdrawn" } } })];
      server[DETAIL] = [ok({ ...outing, mine: { ...mine, state: "withdrawn" } })];
      const check = screen.getByRole("button", { name: "Check interrupted request · lake" });
      await act(async () => { fireEvent.press(check); fireEvent.press(check); });
      expect(count(resolve)).toBe(1);
      expect(screen.getByText("Lake. The withdrawal was recorded. Your party of 2 is withdrawn.")).toBeTruthy();
      expect(screen.queryByText(lost)).toBeNull();
      expect(screen.queryByText(withdraw)).toBeNull();
    });
  it("sends one check for two presses and drops the old warning once the result is read", async () => {
    let finish!: (value: { status: number; body: unknown }) => void;
    await detail(ok(outing));
    server[ACT] = [new Error("offline")];
    await press(withdraw);
    expect(screen.getByText(lost)).toBeTruthy();
    const resolve = `/api/roam/outings/lake/receipts/${sent.find(call => call.body?.action === "withdraw")!.body!.key}/resolve`;
    server[resolve] = [new Promise(done => { finish = done; })];
    const check = screen.getByRole("button", { name: "Check interrupted request · lake" });
    await act(async () => { fireEvent.press(check); fireEvent.press(check); });
    expect(screen.queryByText(/still unavailable/)).toBeNull();
    expect(count(resolve)).toBe(1);
    await act(async () => finish(ok({ receipt: { outcome: "closed_without_effect" }, current: outing })));
    expect(screen.getByText("Lake. The interrupted action had no effect. Your party of 2 is approved.")).toBeTruthy();
    expect(screen.queryByText(lost)).toBeNull();
    expect(screen.getByText(withdraw)).toBeTruthy();
  });
  it("says what the server answered when it refused", async () => {
    await detail(ok(outing));
    server[ACT] = [{ status: 409, body: { error: "x" } }];
    await press(withdraw);
    expect(screen.getByText("The outing changed. Refresh to check the current state.")).toBeTruthy();
    expect(screen.queryByText(lost)).toBeNull();
  });
  it("checks a lost answer about an approval against the list", async () => {
    server[HIDDEN] = [ok({ items: [consent] })];
    server[REVOKE] = [new Error("offline")];
    await detail({ status: 404 });
    await press(`Withdraw my approval · ${when}`);
    expect(screen.getByText(lost)).toBeTruthy();
    const check = "Check if my approval was withdrawn";
    server[HIDDEN] = [new Error("offline")];
    await press(check);
    expect(screen.getByText(lost)).toBeTruthy();
    server[HIDDEN] = [ok({ items: [consent] })];
    await press(check);
    expect(screen.getByText("Your approval is still in place. You can withdraw it.")).toBeTruthy();
    expect(screen.queryByText(lost)).toBeNull();
    await press(`Withdraw my approval · ${when}`);
    server[HIDDEN] = [ok({ items: [] })];
    await press(check);
    expect(screen.getByText(/no longer listed here/)).toBeTruthy();
    expect(screen.queryByText("Your approval was withdrawn.")).toBeNull();
  });
  it("never says that a withdrawal refunds or cancels a payment", async () => {
    await detail(ok(outing));
    const line = "Withdrawing a request gives up its places. This does not confirm a refund or a cancelled payment.";
    expect(money()).toEqual([line]);
    server[ACT] = [ok({ outcome: "withdrawn" })];
    server[DETAIL] = [ok({ ...outing, mine: { ...mine, state: "withdrawn" } })];
    await press(withdraw);
    expect(screen.getByText("Your request was withdrawn.")).toBeTruthy();
    expect(money()).toEqual([]);
  });
});

describe("Live Plans switched off", () => {
  it.each([[[]], [["shared_moments_enabled"]]])("still lists what can be withdrawn, and withdraws it (on: %s)", async flags => {
    mockFlags = flags;
    server[HIDDEN] = [ok({ items: [consent, { ...consent, kind: "request", id: "party" }] }), ok({ items: [consent] })];
    server[ACT] = [ok({ outcome: "withdrawn" })];
    await render(<LivePlans />);
    expect(screen.getByText("Live Plans are unavailable.")).toBeTruthy();
    expect(screen.getByText(`Withdraw my approval · ${when}`)).toBeTruthy();
    await press(withdraw);
    expect(count(ACT)).toBe(1);
    expect(screen.getByText("Your request was withdrawn.")).toBeTruthy();
    // Nothing else of Live Plans is read or offered.
    expect(new Set(sent.map(call => call.path))).toEqual(new Set([HIDDEN, "/api/roam/outings/lake/actions"]));
    expect(screen.queryByText("Show upcoming outings")).toBeNull();
  });
  it("says only that it is unavailable when there is nothing to withdraw, or nobody is signed in", async () => {
    mockFlags = [];
    const view = await render(<LivePlans />);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    await view.unmount();
    sent.length = 0;
    mockUser = null;
    await render(<LivePlans />);
    expect(screen.getByText("Live Plans are unavailable.")).toBeTruthy();
    expect(sent).toEqual([]);
  });
});
