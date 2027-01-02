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
const mockFetch = jest.fn();
jest.mock("../ownedApiRequest.ts", () => ({
  ...jest.requireActual("../ownedApiRequest.ts"),
  fetchOwnedApi: (...sent: unknown[]) => mockFetch(...sent),
}));
const boot = () =>
  require("../roamRecovery.ts") as typeof import("../roamRecovery.ts");
beforeEach(async () => {
  await mockStorage.clear();
  mockFetch.mockReset();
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
    ).rejects.toThrow("Something you sent earlier is still open.");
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
describe("a host who removes a co-host", () => {
  const outing = { id: "outing", checkpoint: 2 };
  const removal = { action: "revoke_cohost" as const, cohostId: "friend" };
  const answer = (status: number, body: object) => ({ ok: status === 200, status, json: async () => body });
  const service = () => require("../roamOutings.ts") as typeof import("../roamOutings.ts");

  it("can tap again after the server said that the outing was busy and nothing was changed", async () => {
    mockFetch
      .mockResolvedValueOnce(answer(409, { error: "outing_busy" }))
      .mockResolvedValueOnce(answer(200, { outcome: "cohost_removed" }));
    const { actOnOuting } = service();
    await expect(actOnOuting(outing, removal)).rejects.toThrow("Nothing was changed. Try again in a moment.");
    expect(await boot().pendingRoamOutings("traveler")).toEqual([]);
    await expect(actOnOuting(outing, removal)).resolves.toEqual({ outcome: "cohost_removed" });
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1]![1].body).toMatchObject({ ...removal, checkpoint: 2 });
    expect(await boot().pendingRoamOutings("traveler")).toEqual([]);
  });

  it.each([[400, {}], [401, {}], [403, { error: "forbidden" }], [404, { error: "not_found" }], [409, { error: "other_commitment" }]])(
    "leaves nothing to be checked after a refusal (%s), since the server keeps no result with it", async (status, body) => {
    mockFetch.mockResolvedValueOnce(answer(status, body)).mockResolvedValueOnce(answer(200, { outcome: "cohost_removed" }));
    const { actOnOuting, RoamRefusal } = service();
    await expect(actOnOuting(outing, removal)).rejects.toBeInstanceOf(RoamRefusal);
    expect(await boot().pendingRoamOutings("traveler")).toEqual([]);
    await expect(actOnOuting(outing, removal)).resolves.toEqual({ outcome: "cohost_removed" });
  });

  it.each([
    ["the answer was lost", () => mockFetch.mockRejectedValueOnce(new Error("Request timed out."))],
    ["the server failed", () => mockFetch.mockResolvedValueOnce(answer(500, { error: "db_error" }))],
  ])("must check the first request when %s", async (_what, prepare) => {
    prepare();
    const { actOnOuting, resolveRoamAction } = service();
    await expect(actOnOuting(outing, removal)).rejects.toThrow("We got no answer, so we do not know if this went through.");
    await expect(actOnOuting(outing, removal)).rejects.toThrow('Press "Check interrupted request" on this page first.');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    // A busy answer to the check itself says nothing about the first request.
    mockFetch.mockResolvedValueOnce(answer(409, { error: "outing_busy" }));
    await expect(resolveRoamAction("traveler", "outing")).rejects.toThrow("Try again in a moment.");
    expect(await boot().pendingRoamOutings("traveler")).toEqual(["outing"]);
  });
});
describe("what the services say to a person", () => {
  const answer = (status: number, body: object = {}) => ({ ok: status === 200, status, json: async () => body });
  const service = () => require("../roamOutings.ts") as typeof import("../roamOutings.ts");
  const { errorCopy } = jest.requireActual<typeof import("../../lib/errorCopy.ts")>("../../lib/errorCopy.ts");
  const own = "The offers could not be loaded.";
  const said = (work: Promise<unknown>) => work.then(() => "no refusal", (err: unknown) => errorCopy(err, own));
  /** Words for the makers of the app, not for the person who holds it. */
  const jargon = /\b(?:result|state|submission|submit|queue|filings?|filed|window|inventory|eligible|retry|contribution|release)\b/i;

  it.each([
    "asset_unavailable", "party_review_required", "review_selection_again", "coordinator_changed", "other_commitment", "queue_changed",
    "outside_release", "offer_unavailable", "already_bound", "invalid_window", "outside_live_window", "outing_busy", "stale_revision",
  ])("says %s in plain words that reach the page", async (error) => {
    mockFetch.mockResolvedValueOnce(answer(409, { error }));
    const text = await said(service().assistance({}));
    expect(text).not.toBe(own);
    expect(text).not.toMatch(jargon);
    expect(text).not.toMatch(/_|[–—]/);
  });

  it("does not claim an outing changed, or that access was lost, when the server only refused", async () => {
    mockFetch.mockResolvedValueOnce(answer(409, { error: "invalid_party" }));
    expect(await said(service().assistance({}))).toBe("The outing may have changed. Refresh to see how it is now.");
    for (const status of [403, 404]) {
      mockFetch.mockResolvedValueOnce(answer(status));
      expect(await said(service().ownedRoamSources())).toBe("This is not open to you right now. Refresh and look again.");
    }
    mockFetch.mockResolvedValueOnce(answer(401));
    expect(await said(service().ownedRoamSources())).toBe("Sign in again to continue.");
  });

  it.each([500, 503, 408])("leaves the words to the page after %s, which knows what was asked", async (status) => {
    mockFetch.mockResolvedValue(answer(status));
    expect(await said(service().ownedRoamSources())).toBe(own);
    expect(await said(service().updateCohost("outing", { id: "invite", checkpoint: 1, action: "close" })))
      .toBe("We got no answer, so we do not know if this went through. Check on this page how it stands before you try again.");
  });

  it("never says try again when a request left and its answer is missing", async () => {
    mockFetch.mockRejectedValue(new Error("Request timed out. Try again."));
    expect(await said(service().assistance({ action: "file", token: "t" }))).toBe("The offers could not be loaded. Check your connection.");
  });

  it("says that the entry was not accepted, and not that the outing changed", async () => {
    mockFetch.mockResolvedValueOnce(answer(400, { error: "invalid_payload" }));
    expect(await said(service().assistance({ action: "grant" }))).toBe("This was not accepted. Check what you entered, then try again.");
  });

  it("tells an invitation that never left this device from one whose answer was lost", async () => {
    const { RequestNotSentError } = jest.requireActual<typeof import("../ownedApiRequest.ts")>("../ownedApiRequest.ts");
    mockFetch.mockRejectedValueOnce(new RequestNotSentError("Sign in again to continue."));
    expect(await said(service().updateCohost("outing", { id: "invite", checkpoint: 1, action: "accept" }))).toBe("Sign in again to continue.");
  });

  it("names the step that is still open, and where it is", async () => {
    const recovery = boot(), sent = { kind: "publish" as const, parent: "post", body: { id: "one" } };
    let finish!: () => void;
    const first = recovery.submitReviewed(sent, false, () => new Promise<void>((done) => { finish = done; }));
    expect(await said(recovery.submitReviewed(sent, false, jest.fn()))).toBe("This is already being sent. Wait a moment for the answer.");
    await new Promise((done) => setTimeout(done));
    finish();
    await first;
    expect(await said(recovery.submitReviewed(sent, true, jest.fn()))).toBe("This has changed in the meantime. Open this page again to see how it stands.");
  });
});
