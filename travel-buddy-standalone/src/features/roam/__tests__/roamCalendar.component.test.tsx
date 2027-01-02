import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import Calendar from "../../../../app/roam/calendar.tsx";
import Detail from "../../../../app/roam/outing/[id].tsx";
import { fetchOwnedApi } from "../../../services/ownedApiRequest.ts";

let mockViewer = "pat";
jest.mock("expo-router", () => ({
  ...jest.requireActual("expo-router"),
  useLocalSearchParams: () => ({ id: "lake" }),
}));
jest.mock("../../../context/SessionContext", () => ({
  ...jest.requireActual("../../../context/SessionContext"),
  useSession: () => ({ userId: mockViewer }),
}));
jest.mock("../../../services/messagingOwnerRequest", () => ({
  ...jest.requireActual("../../../services/messagingOwnerRequest"),
  captureMessagingOwnerRequest: () => {
    const ownerId = mockViewer;
    return { ownerId, isCurrent: () => mockViewer === ownerId, invalidate: jest.fn() };
  },
}));
jest.mock("../../../services/roamOutings", () => ({
  ...jest.requireActual("../../../services/roamOutings"),
  openOutingDetail: async () => ({ id: "lake", meeting: "Lake", active: true, open: true, remaining: 2 }),
  myRoamWithdrawals: async () => ({ items: [] }),
}));
jest.mock("../../../services/ownedApiRequest", () => ({
  ...jest.requireActual("../../../services/ownedApiRequest"),
  fetchOwnedApi: jest.fn(),
}));
const api = jest.mocked(fetchOwnedApi);
const reply = (data: unknown) => ({ ok: true, status: 200, json: async () => data });
/** The year these dates lie in: always 14 years ahead, so that none of them is ever over. */
const YEAR = new Date().getFullYear() + 14;
const entry = { id: "lake", meeting: "Lake", startsAt: `${YEAR}-01-02T10:00Z`, endsAt: `${YEAR}-01-02T12:00Z`,
  status: "upcoming", membership: "approved", party: 2, confirmed: true, checkpoint: 1, acceptedCheckpoint: 1 };
beforeEach(() => { mockViewer = "pat"; api.mockReset(); });

it("saves only the reviewed outing reference", async () => {
  api.mockResolvedValueOnce(reply({ linked: true }));
  await render(<Detail />);
  await fireEvent.press(await screen.findByText("Save to Roam calendar"));
  expect(await screen.findByText(/Nothing about your places has changed/)).toBeTruthy();
  expect(api).toHaveBeenCalledTimes(1);
  expect(api).toHaveBeenCalledWith("/api/roam/calendar", expect.objectContaining({ body: { action: "save", outing: "lake" } }));
});

it("refreshes confirmation after a move and removes only the link", async () => {
  api.mockResolvedValueOnce(reply({ items: [entry] }))
    .mockResolvedValueOnce(reply({ items: [{ ...entry, confirmed: false, needsReconfirm: true, checkpoint: 2 }] }))
    .mockResolvedValueOnce(reply({ linked: false })).mockResolvedValueOnce(reply({ items: [] }));
  await render(<Calendar />);
  expect(await screen.findByText("Confirmed")).toBeTruthy();
  await fireEvent.press(screen.getByText("Refresh calendar"));
  expect(await screen.findByText(/Meeting changed/)).toBeTruthy();
  expect(screen.queryByText("Confirmed")).toBeNull();
  expect(screen.getByText("The meeting details changed after you agreed.")).toBeTruthy();
  await fireEvent.press(screen.getByText("Remove from calendar"));
  expect(await screen.findByText("No saved outings.")).toBeTruthy();
  expect(api.mock.calls.map(c=>c[1]?.body)).toEqual([{action:"list"},{action:"list"},
    {action:"remove",outing:"lake"},{action:"list"}]);
});

it("discards an old account's delayed calendar after a switch", async () => {
  let finish!: (r: ReturnType<typeof reply>) => void;
  api.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(reply({ items: [] }));
  const view = await render(<Calendar />);
  mockViewer = "lee";
  await view.rerender(<Calendar />);
  await act(async () => { finish(reply({ items: [entry] })); });
  expect(await screen.findByText("No saved outings.")).toBeTruthy();
  expect(screen.queryByText("Lake")).toBeNull();
});
