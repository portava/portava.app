import React from "react";
import { Alert } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import Activity from "../../../../app/roam/activity.tsx";
import Communities from "../../../../app/roam/communities.tsx";
import { fetchOwnedApi } from "../../../services/ownedApiRequest.ts";
import { router } from "expo-router";

jest.mock("expo-router", () => ({
  ...jest.requireActual("expo-router"),
  useFocusEffect: (cb: () => () => void) =>
    require("react").useEffect(cb, [cb]),
  router: { ...jest.requireActual("expo-router").router, push: jest.fn() },
}));
jest.mock("../../../context/SessionContext", () => ({
  ...jest.requireActual("../../../context/SessionContext"),
  useSession: () => ({ userId: "viewer" }),
}));
jest.mock("../../../context/FeatureFlagsContext", () => ({
  ...jest.requireActual("../../../context/FeatureFlagsContext"),
  useFeatureFlags: () => ({ isEnabled: () => true }),
}));
jest.mock("../../../services/ownedApiRequest", () => ({
  ...jest.requireActual("../../../services/ownedApiRequest"),
  fetchOwnedApi: jest.fn(),
}));

const request = jest.mocked(fetchOwnedApi);
const response = (data: unknown, status = 200) =>
  ({ ok: status === 200, status, json: async () => data }) as Response;
beforeEach(() => jest.clearAllMocks());

it("rechecks activity on open and clears a withdrawn notice", async () => {
  request
    .mockResolvedValueOnce(
      response({
        items: [
          {
            id: "notice",
            object: "post",
            kind: "post",
            topic: "mention",
            sent: "2026-12-10T12:00:00Z",
          },
        ],
        nextCursor: null,
      }),
    )
    .mockResolvedValueOnce(response({}, 404));
  await render(<Activity />);
  await screen.findByText("Mention");
  await act(async () => fireEvent.press(screen.getByText("Mention")));
  await screen.findByText("This activity is no longer available.");
  expect(screen.queryByText("Mention")).toBeNull();
  expect(router.push).not.toHaveBeenCalled();
  expect(request.mock.calls[1][0]).toBe("/api/roam/activity?notice=notice");
});

it("lists the next set of communities and refreshes after a follow", async () => {
  const groups = Array.from({ length: 50 }, (_, i) => ({
    id: String(i),
    name: "Community " + i,
    owned: false,
    published: true,
    following: false,
  }));
  const group = {
    id: "last",
    name: "Final community",
    owned: false,
    published: true,
    following: false,
  };
  request
    .mockResolvedValueOnce(response({ communities: groups }))
    .mockResolvedValueOnce(response({ communities: [group] }))
    .mockResolvedValueOnce(response({ following: true }))
    .mockResolvedValueOnce(
      response({ communities: [{ ...group, following: true }] }),
    );
  await render(<Communities />);
  await screen.findByText("Next page");
  await act(async () => fireEvent.press(screen.getByText("Next page")));
  await screen.findByText("Final community");
  expect(screen.queryByText("Community 0")).toBeNull();
  expect(request.mock.calls[1][0]).toBe("/api/roam/communities?after=49");
  expect(screen.getByRole("button", { name: "Follow, Final community" })).toBeTruthy(); // fifty of them would sound the same
  await act(async () => fireEvent.press(screen.getByText("Follow")));
  await waitFor(() => expect(screen.getByText("Unfollow")).toBeTruthy());
  expect(request.mock.calls[2][1]).toEqual(
    expect.objectContaining({ method: "POST", body: { action: "follow" } }),
  );
});

it("asks before a community stops publishing, because its followers are lost", async () => {
  const ask = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const group = { id: "mine", name: "Harbour walkers", owned: true, published: true, following: false };
  request.mockResolvedValue(response({ communities: [group] }));
  await render(<Communities />);
  await act(async () => fireEvent.press(await screen.findByText("Stop publishing and remove followers")));
  expect(request).toHaveBeenCalledTimes(1); // only the list so far
  const [title, what, choices] = ask.mock.calls[0]!;
  expect(title).toBe("Stop publishing Harbour walkers?");
  // What the server deletes with it (migration 4252): every follow and every shared post, but no post and no community.
  expect(what).toMatch(/everyone who follows it stops following it\. Your posts stay, but they are no longer shared to it\. .*without followers and without posts\./);
  expect(choices!.map((c) => c.text)).toEqual(["Keep it", "Stop publishing"]);
  await act(async () => { choices![1]!.onPress!(); });
  expect(request.mock.calls[1]).toEqual(["/api/roam/communities/mine", expect.objectContaining({ body: { action: "disable" } })]);
  ask.mockRestore();
});

it("tells a list that could not be read from a follow that is not confirmed", async () => {
  request.mockResolvedValueOnce(response({}, 503));
  await render(<Communities />);
  expect(await screen.findByText("This could not be loaded. Please try again.")).toBeTruthy();
  request.mockResolvedValueOnce(response({ communities: [{ id: "one", name: "Harbour walkers", owned: false, published: true, following: false }] }));
  await act(async () => fireEvent.press(screen.getByText("Refresh")));
  request.mockResolvedValueOnce(response({}, 503));
  await act(async () => fireEvent.press(await screen.findByText("Follow")));
  expect(await screen.findByText("We could not confirm this. Refresh to see how it stands.")).toBeTruthy();
  request.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await act(async () => fireEvent.press(screen.getByText("Refresh")));
  expect(await screen.findByText("This could not be loaded. Check your connection and try again.")).toBeTruthy();
});

it("can continue past an Activity page whose notices were all withdrawn", async () => {
  request
    .mockResolvedValueOnce(response({ items: [], nextCursor: "more" }))
    .mockResolvedValueOnce(
      response({
        items: [
          {
            id: "notice",
            object: "post",
            kind: "post",
            topic: "reply",
            sent: "2026-12-10T12:00:00Z",
          },
        ],
        nextCursor: null,
      }),
    );
  await render(<Activity />);
  await screen.findByText("No current notices on this page.");
  await act(async () => fireEvent.press(screen.getByText("Next activity")));
  await screen.findByText("Reply");
  expect(request.mock.calls[1][0]).toBe("/api/roam/activity?cursor=more");
});
