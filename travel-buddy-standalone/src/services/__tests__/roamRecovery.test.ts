const mockDisk = new Map<string, string>();
let mockUser = "traveler";
const mockSet = jest.fn(async (k: string, v: string) => {
  mockDisk.set(k, v);
});
jest.mock("@react-native-async-storage/async-storage", () => ({
  __esModule: true,
  default: {
    getItem: async (k: string) => mockDisk.get(k) ?? null,
    setItem: (...args: [string, string]) => mockSet(...args),
    removeItem: async (k: string) => {
      mockDisk.delete(k);
    },
    getAllKeys: async () => [...mockDisk.keys()],
  },
}));
jest.mock("../observedOwnerSnapshot.ts", () => ({
  captureObservedOwnerSnapshot: () => {
    const ownerId = mockUser;
    return { ownerId, isCurrent: () => ownerId === mockUser };
  },
}));
jest.mock("expo-modules-core", () => ({
  uuid: { v4: () => "fixed-operation" },
}));
const boot = () =>
  require("../roamRecovery.ts") as typeof import("../roamRecovery.ts");
beforeEach(() => {
  mockDisk.clear();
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
it("sends no request when durable storage is unavailable", async () => {
  mockSet.mockRejectedValueOnce(new Error("storage full"));
  const send = jest.fn();
  await expect(boot().sendDurableRoamAction("outing", send)).rejects.toThrow(
    "storage full",
  );
  expect(send).not.toHaveBeenCalled();
});
