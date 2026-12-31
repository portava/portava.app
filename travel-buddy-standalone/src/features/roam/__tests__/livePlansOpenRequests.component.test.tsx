// Where Live Plans puts what is still open: above the search when it was open before the visit, where it happened when it
// is made now. Only the network, the session and the router are replaced; the saved keys and the lists are the real ones.
import React from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import LivePlans from "../../../../app/roam/live-plans.tsx";
import { fetchOwnedApi } from "../../../services/ownedApiRequest.ts";
import { publishLivePlan, type DatedOuting } from "../../../services/roamOutings.ts";
import { dayTime } from "../../../lib/dateTime/dayTime.ts";
import { ARRIVING_MS, OPENING_MS } from "../openRequestPlace.ts";

const mockOwner = () => {
  let valid = true;
  return { ownerId: "pat", sessionId: "fixture", isCurrent: () => valid, invalidate: () => { valid = false; } };
};
jest.mock("expo-router", () => ({ ...jest.requireActual("expo-router"), useLocalSearchParams: () => ({}) }));
jest.mock("../../../context/SessionContext", () => ({
  ...jest.requireActual("../../../context/SessionContext"),
  useSession: () => ({ userId: "pat" }),
}));
jest.mock("../../../context/FeatureFlagsContext", () => ({
  ...jest.requireActual("../../../context/FeatureFlagsContext"),
  useFeatureFlags: () => ({ isEnabled: (flag: string) => flag !== "roam_assisted_offers_enabled" }),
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
const count = (path: string) => sent.filter(call => call.path === path).length;
const ok = (body: unknown) => ({ status: 200, body });

const HIDDEN = "/api/roam/my-withdrawals", SEARCH = "/api/roam/upcoming-plans";
const startsAt = "2040-01-02T10:00:00Z", when = dayTime(startsAt);
const CHECK = "Check interrupted request", APPROVAL = `Withdraw my approval · ${when}`, REQUEST = `Withdraw this request · ${when}`;
const consent = { kind: "consent", id: "link", outing: "lake", checkpoint: 1, startsAt };
const card = { id: "arch", card: "seen", activity: "Walk", place: "Park", meeting: "Arch", checkpoint: 1, upcoming: true,
  party: 1, remaining: 3, startsAt, meetUntil: startsAt, requestUntil: "2040-01-02T09:00:00Z" };

const ASK = `Request 1 place, Walk, Park, ${dayTime(card.startsAt)}`; // which outing, for somebody who hears the page
const pressed = (name: string) => act(async () => { fireEvent.press(screen.getByRole("button", { name })); });
const type = (label: string, text: string) => act(async () => { fireEvent.changeText(screen.getByLabelText(label), text); });
/** The place in the order of the page, in which it is also read out. */
const at = (words: string) => {
  const place = JSON.stringify(screen.toJSON()).indexOf(JSON.stringify(words));
  if (place < 0) throw new Error(`"${words}" is not on the page`);
  return place;
};
const aboveSearch = (words: string) => at(words) < at("Party size");
const keepLost = (outing: string) => AsyncStorage.setItem(`roam.pending.v1/pat/${outing}`, "key-" + outing);

beforeEach(async () => {
  jest.useFakeTimers({ now: Date.parse("2040-01-01T08:00:00Z") });
  await AsyncStorage.clear();
  for (const key of Object.keys(server)) delete server[key];
  sent.length = 0;
  server[HIDDEN] = [ok({ items: [] })];
  server["/api/roam/host-invites"] = [ok({ invites: [] })];
  server["/api/roam/my-live-plans"] = [ok({ outings: [] })];
  server[SEARCH] = [ok({ cards: [card] })];
  jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove: () => {} } as never);
  jest.mocked(fetchOwnedApi).mockImplementation(async (path, options) => {
    const body = options?.body as Record<string, unknown> | undefined;
    sent.push({ path, body });
    const queue = server[path + (body?.action ? " " + body.action : "")] ?? server[path];
    if (!queue?.length) throw new Error("No answer prepared for " + path);
    const reply = await (queue.length > 1 ? queue.shift()! : queue[0]!);
    if (reply instanceof Error) throw reply;
    return { ok: reply.status < 400, status: reply.status, json: async () => reply.body } as never;
  });
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

async function askNow() {
  await type("City", "Lisbon");
  await pressed("Show upcoming outings");
  server["/api/roam/outings/arch/actions request"] = [new Error("offline")];
  await pressed(ASK);
}

it("puts what was open before the visit above the search", async () => {
  await keepLost("lake");
  server[HIDDEN] = [ok({ items: [consent] })];
  await render(<LivePlans />);
  expect(aboveSearch(CHECK)).toBe(true);
  expect(aboveSearch(APPROVAL)).toBe(true);
  // Beginning with the page moves nothing, and the list was read once.
  await type("City", "Lisbon");
  await pressed("Show upcoming outings");
  expect(aboveSearch(CHECK)).toBe(true);
  expect(aboveSearch(APPROVAL)).toBe(true);
  expect(count(HIDDEN)).toBe(1);
});

it("keeps one that is made now beside the results, and the older one above", async () => {
  await render(<LivePlans />);
  await askNow();
  expect(aboveSearch(CHECK)).toBe(false);
  expect(at(CHECK)).toBeLessThan(at("Your outings"));
  await screen.unmount();
  // On the next visit it is one from before.
  await render(<LivePlans />);
  expect(aboveSearch(CHECK)).toBe(true);
  await screen.unmount();
  await AsyncStorage.clear();
  await keepLost("lake");
  await render(<LivePlans />);
  await askNow();
  const both = [`${CHECK} 1`, `${CHECK} 2`];
  expect(both.filter(aboveSearch)).toHaveLength(1);
});

it("tells the answer where the check was pressed, and does not take a later request for the older one", async () => {
  await keepLost("arch");
  server["/api/roam/outings/arch/receipts/key-arch/resolve"] = [ok({ receipt: { outcome: "withdrawn" }, current: null })];
  await render(<LivePlans />);
  await pressed(CHECK);
  expect(aboveSearch("The withdrawal was recorded. This outing is no longer open to you.")).toBe(true);
  expect(screen.queryByText(CHECK)).toBeNull();
  await askNow();
  expect(aboveSearch(CHECK)).toBe(false);
});

it("keeps one that is being checked in its place while something else on the page is answered", async () => {
  let fail!: (reason: Error) => void;
  await keepLost("lake");
  server["/api/roam/outings/lake/receipts/key-lake/resolve"] = [new Promise((_, no) => { fail = no; })];
  await render(<LivePlans />);
  await pressed(CHECK);
  server["/api/roam/outings/arch/actions request"] = [ok({ outcome: "pending" })];
  await type("City", "Lisbon");
  await pressed("Show upcoming outings");
  await pressed(ASK);
  // The check still runs: its button is there, shut, and not gone as if it had an answer.
  expect(aboveSearch(CHECK)).toBe(true);
  expect(screen.getByRole("button", { name: CHECK })).toBeDisabled();
  await act(async () => { fail(new Error("offline")); });
  expect(aboveSearch(CHECK)).toBe(true);
  expect(screen.getByRole("button", { name: CHECK })).toBeEnabled();
  expect(aboveSearch("There is still no answer. Check again when you are online and can open this outing.")).toBe(true);
});

it.each([["somebody types", async () => { await type("City", "L"); }],
  ["somebody touches the page", async () => { await act(async () => { screen.root!.props.onStartShouldSetResponderCapture(); }); }],
  ["two seconds have passed", async () => { await act(async () => { await jest.advanceTimersByTimeAsync(OPENING_MS); }); }],
])("a list that comes after %s goes below the search, and is not read again", async (_name, begins) => {
  let answer!: (reply: { status: number; body: unknown }) => void;
  server[HIDDEN] = [new Promise(done => { answer = done; })];
  await render(<LivePlans />);
  await begins();
  await act(async () => { answer(ok({ items: [consent] })); });
  expect(aboveSearch(APPROVAL)).toBe(false);
  expect(count(HIDDEN)).toBe(1);
});

it("keeps an open request on the page when the device cannot be read again", async () => {
  await keepLost("lake");
  await render(<LivePlans />);
  server["/api/roam/outings/arch/actions request"] = [ok({ outcome: "pending" })];
  await type("City", "Lisbon");
  await pressed("Show upcoming outings");
  const keys = jest.mocked(AsyncStorage.getAllKeys), readable = keys.getMockImplementation()!;
  keys.mockRejectedValue(new Error("storage"));
  await pressed(ASK);
  keys.mockImplementation(readable);
  expect(count("/api/roam/outings/arch/actions")).toBe(1);
  expect(aboveSearch(CHECK)).toBe(true);
});

it("puts a list that comes late after the results, which stay where they are", async () => {
  let answer!: (reply: { status: number; body: unknown }) => void;
  server[HIDDEN] = [new Promise(done => { answer = done; })];
  await render(<LivePlans />);
  await type("City", "Lisbon");
  await pressed("Show upcoming outings");
  await act(async () => { answer(ok({ items: [consent] })); });
  expect(at("Request 1 place")).toBeLessThan(at(APPROVAL));
  expect(at(APPROVAL)).toBeLessThan(at("Your outings"));
});

it("says above the search that the list could not be read, and lists it there once it can", async () => {
  const again = "Check for requests I can withdraw";
  server[HIDDEN] = [new Error("offline"), ok({ items: [consent] })];
  await render(<LivePlans />);
  expect(aboveSearch(again)).toBe(true);
  await pressed(again);
  expect(aboveSearch(APPROVAL)).toBe(true);
});

it("puts the check of a withdrawal beside the withdrawal", async () => {
  server[HIDDEN] = [ok({ items: [{ ...consent, kind: "request", id: "party" }] })];
  server["/api/roam/outings/lake/actions withdraw"] = [new Error("offline")];
  await render(<LivePlans />);
  // The list has just come in, where a field stood: a press that was meant for the field withdraws nothing.
  await pressed(REQUEST);
  expect(count("/api/roam/outings/lake/actions")).toBe(0);
  await act(async () => { await jest.advanceTimersByTimeAsync(ARRIVING_MS); });
  await pressed(REQUEST);
  expect(count("/api/roam/outings/lake/actions")).toBe(1);
  expect(aboveSearch("The answer was lost, so we do not know if this was withdrawn. Check before trying again.")).toBe(true);
  expect(aboveSearch(CHECK)).toBe(true);
});

it("withdraws at the first press when the same list was only read again", async () => {
  server[HIDDEN] = [ok({ items: [{ ...consent, kind: "request", id: "party" }] })];
  server["/api/roam/outings/lake/actions withdraw"] = [ok({ outcome: "withdrawn" })];
  server["/api/roam/outings/arch/actions request"] = [ok({ outcome: "pending" })];
  await render(<LivePlans />);
  await act(async () => { await jest.advanceTimersByTimeAsync(ARRIVING_MS); });
  await type("City", "Lisbon");
  await pressed("Show upcoming outings");
  await pressed(ASK);
  expect(count(HIDDEN)).toBeGreaterThan(1);
  await pressed(REQUEST);
  expect(count("/api/roam/outings/lake/actions")).toBe(1);
});

it("keeps a publication without an answer beside its form, and above the search on the next visit", async () => {
  const again = `Send it again, Your Live Plan, Walk, meeting at Arch, ${when}`;
  server["/api/roam/publications"] = [new Error("offline")];
  await render(<LivePlans />);
  // As the form sends it.
  await act(async () => { await publishLivePlan("id", "post", "venue", "Walk", "UTC", { meeting: "Arch", startsAt } as DatedOuting).catch(() => {}); });
  expect(at(again)).toBeGreaterThan(at("Publish a Live Plan"));
  await screen.unmount();
  await render(<LivePlans />);
  expect(aboveSearch(again)).toBe(true);
  server["/api/roam/publications"] = [ok({ outcome: "open" })];
  await pressed(again);
  expect(count("/api/roam/publications")).toBe(2);
  expect(screen.queryByText("Send it again")).toBeNull();
});
