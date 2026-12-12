// Keep the mapped AsyncStorage test store alive across simulated process restarts.
const mockStorage = jest.requireActual<
  jest.Mocked<typeof import("@react-native-async-storage/async-storage").default>
>("@react-native-async-storage/async-storage");
jest.mock("@react-native-async-storage/async-storage", () => mockStorage);
let mockUser = "traveler";
jest.mock("../observedOwnerSnapshot.ts", () => ({
  ...jest.requireActual("../observedOwnerSnapshot.ts"),
  captureObservedOwnerSnapshot: () => {
    const ownerId = mockUser;
    let valid = true;
    return {
      ownerId,
      sessionId: "fixture-session",
      isCurrent: () => valid && ownerId === mockUser,
      invalidate: () => { valid = false; },
    };
  },
}));
const boot = () =>
  require("../roamRecovery.ts") as typeof import("../roamRecovery.ts");
beforeEach(async () => {
  await mockStorage.clear();
  mockUser = "traveler";
  jest.resetModules();
});
it("restores only the initiating owner's intent and resolves the original key on restart", async () => {
  const first = boot(),
    send = jest.fn(async (_key: string) => {
      throw Error("reply lost");
    });
  await expect(first.sendDurableRoamAction("outing", send)).rejects.toThrow(
    "reply lost",
  );
  jest.resetModules();
  const next = boot();
  mockUser = "other";
  expect(await next.pendingRoamOutings("other")).toEqual([]);
  mockUser = "traveler";
  expect(await next.pendingRoamOutings("traveler")).toEqual(["outing"]);
  await expect(next.sendDurableRoamAction("outing", send)).rejects.toThrow(
    "interrupted",
  );
  await expect(
    next.resolveDurableRoamAction("traveler", "outing", async () => {
      throw Error("offline");
    }),
  ).rejects.toThrow("offline");
  const key = await next.resolveDurableRoamAction(
    "traveler",
    "outing",
    async (k) => k,
  );
  expect(key).toBe(send.mock.calls[0]?.[0]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(await next.pendingRoamOutings("traveler")).toEqual([]);
});
it.each(["schedule", "publish", "attach", "group"] as const)(
  "restores the original %s terms after a lost response and process restart",
  async (kind) => {
    const original = {
      kind,
      parent: "parent",
      body: { id: "first", audience: "group", checkpoint: 2 },
    };
    const service = boot();
    await expect(
      service.submitReviewed(original, false, async () => {
        throw Error("lost");
      }),
    ).rejects.toThrow("lost");
    jest.resetModules();
    const next = boot();
    mockUser = "other";
    expect(await next.pendingSubmissions("other")).toEqual([]);
    mockUser = "traveler";
    expect(await next.pendingSubmissions("traveler")).toEqual([original]);
    await expect(
      next.submitReviewed(
        { ...original, body: { id: "new" } },
        false,
        jest.fn(),
      ),
    ).rejects.toThrow("interrupted");
    const send = jest.fn(async () => ({ outcome: "acknowledged" }));
    await next.submitReviewed(
      (await next.pendingSubmissions("traveler"))[0]!,
      true,
      send,
      "traveler",
    );
    expect(send.mock.calls).toHaveLength(1);
    expect(await next.pendingSubmissions("traveler")).toEqual([]);
  },
);
it("restores an editable draft only for its original owner and source after restart", async () => {
  const draft = { meeting: "South gate", capacity: "", publicMedia: false };
  await boot().saveRoamDraft("traveler", "publish/post", draft);
  jest.resetModules();
  expect(await boot().readRoamDraft("traveler", "publish/post")).toEqual(draft);
  expect(await boot().readRoamDraft("traveler", "publish/other")).toBeNull();
  mockUser = "other";
  expect(await boot().readRoamDraft("other", "publish/post")).toBeNull();
});
it("sends no request when durable storage is unavailable", async () => {
  mockStorage.setItem.mockRejectedValueOnce(new Error("storage full"));
  const send = jest.fn();
  await expect(boot().sendDurableRoamAction("outing", send)).rejects.toThrow(
    "storage full",
  );
  expect(send).not.toHaveBeenCalled();
});
