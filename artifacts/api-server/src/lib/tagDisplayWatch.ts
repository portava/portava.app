import { createHmac } from "node:crypto";
import type { getServiceClient } from "./supabase.js";

function grantFor(viewer: string, revision: string): string | null {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return key ? createHmac("sha256", key).update("tag-display-v1\0" + viewer + "\0" + revision).digest("hex") : null;
}

type Client = NonNullable<ReturnType<typeof getServiceClient>>;

async function readRevision(sc: Client): Promise<string | null> {
  try {
    const { data, error } = await sc.from("tag_display_revision").select("revision").eq("singleton", true).abortSignal(AbortSignal.timeout(2500)).maybeSingle();
    return !error && typeof data?.revision === "string" ? data.revision : null;
  } catch { return null; }
}

/** Start this read before fetching approved tags. A concurrent revocation can
 * leave only the older grant on that response, never the newer one. */
export async function currentTagDisplayGrant(sc: Client, viewer?: string): Promise<string | null> {
  if (!viewer || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  const revision = await readRevision(sc);
  return revision ? grantFor(viewer, revision) : null;
}

type Listener = (revision: string | null) => void;
const waiting = new Set<Listener>();
let client: Client | null = null;
let channel: ReturnType<Client["channel"]> | null = null;
let poll: ReturnType<typeof setInterval> | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;
let reading = false;
let again = false;

/** A single read per API process serves every connected viewer. Payloads
 * from Realtime are only wake-ups; the database supplies the authority. */
export async function wakeTagDisplayWatchers(): Promise<void> {
  if (!waiting.size || !client) return;
  if (reading) { again = true; return; }
  reading = true;
  try {
    do {
      again = false;
      const revision = await readRevision(client);
      for (const notify of Array.from(waiting)) notify(revision);
    } while (again && waiting.size);
  } finally { reading = false; }
}

function listen(sc: Client) {
  if (idle) { clearTimeout(idle); idle = null; }
  if (poll) return;
  client = sc;
  // Supabase Realtime is the cross-instance fast path. A store read also
  // covers dropped notifications and installations without a realtime service.
  try {
    channel = sc.channel("tag-display-revision-server")
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "tag_display_revision" }, () => { void wakeTagDisplayWatchers(); })
      .subscribe();
  } catch { channel = null; }
  poll = setInterval(() => { void wakeTagDisplayWatchers(); }, 1000);
  poll.unref();
}

function stopWhenIdle() {
  if (waiting.size || idle) return;
  idle = setTimeout(() => {
    idle = null;
    if (waiting.size) return;
    if (poll) clearInterval(poll);
    poll = null;
    if (channel && client) void client.removeChannel(channel).catch(() => {});
    channel = null;
    client = null;
  }, 1500);
  idle.unref();
}

/** An authenticated long poll works on native and web. Release all work on
 * disconnect. The response contains only the viewer's opaque grant. */
export function watchTagDisplay(sc: Client, viewer: string, after: string | null, signal: AbortSignal): Promise<string | null> {
  if (!after) return currentTagDisplayGrant(sc, viewer);
  if (signal.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    let done = false;
    let last: string | null = null;
    let observedAt = 0;
    const finish = (value: string | null) => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      waiting.delete(changed);
      signal.removeEventListener("abort", cancelled);
      stopWhenIdle();
      resolve(value);
    };
    const changed = (revision: string | null) => {
      observedAt = Date.now();
      last = revision ? grantFor(viewer, revision) : null;
      if (last !== after) finish(last);
    };
    const cancelled = () => finish(null);
    const timeout = setTimeout(() => finish(Date.now() - observedAt < 2_500 ? last : null), 15_000);
    waiting.add(changed);
    signal.addEventListener("abort", cancelled, { once: true });
    listen(sc);
    void wakeTagDisplayWatchers();
  });
}
