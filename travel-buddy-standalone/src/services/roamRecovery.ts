import AsyncStorage from "@react-native-async-storage/async-storage";
import { uuid } from "expo-modules-core";
import {
  captureObservedOwnerSnapshot,
  type MessagingOwnerRequest,
} from "./observedOwnerSnapshot.ts";

const draftSlot = (owner: string, scope: string) =>
  "roam.drafts.v1/" +
  encodeURIComponent(owner) +
  "/" +
  encodeURIComponent(scope);
export async function saveRoamDraft(
  viewer: string,
  scope: string,
  terms: object,
) {
  const owner = pendingRoamOwner(viewer);
  await AsyncStorage.setItem(
    draftSlot(owner.ownerId, scope),
    JSON.stringify(terms),
  );
}
export async function readRoamDraft(
  viewer: string,
  scope: string,
): Promise<unknown> {
  const owner = pendingRoamOwner(viewer),
    saved = await AsyncStorage.getItem(draftSlot(owner.ownerId, scope));
  return owner.isCurrent() && saved ? JSON.parse(saved) : null;
}
export type RoamSubmission = {
  kind: "schedule" | "publish" | "attach" | "group";
  parent: string;
  body: Record<string, unknown>;
};
const submissionPrefix = (viewer: string) =>
  "roam.submissions.v1/" + encodeURIComponent(viewer) + "/";
function submissionKey(s: Pick<RoamSubmission, "kind" | "parent">) {
  return s.kind + "/" + s.parent;
}
export async function pendingSubmissions(viewer: string) {
  const owner = pendingRoamOwner(viewer),
    prefix = submissionPrefix(viewer);
  const keys = (await AsyncStorage.getAllKeys()).filter(
    (k) => k.startsWith(prefix) && !inFlight.has(k),
  );
  const saved = await Promise.all(keys.map((k) => AsyncStorage.getItem(k)));
  return owner.isCurrent()
    ? saved
        .filter((s): s is string => !!s)
        .map((s) => JSON.parse(s) as RoamSubmission)
    : [];
}
export async function submitReviewed<T>(
  submission: RoamSubmission,
  retry: boolean,
  send: (s: RoamSubmission, owner: MessagingOwnerRequest) => Promise<T>,
  viewer?: string,
) {
  const owner = pendingRoamOwner(viewer),
    slot = submissionPrefix(owner.ownerId) + submissionKey(submission);
  if (inFlight.has(slot)) throw Error("This is already being sent. Wait a moment for the answer.");
  inFlight.add(slot);
  try {
    const saved = await AsyncStorage.getItem(slot);
    if (retry && saved !== JSON.stringify(submission))
      throw Error("This has changed in the meantime. Open this page again to see how it stands.");
    if (!retry && saved)
      throw Error("Something you sent earlier is still open. Send it again or forget it, here on this page, before you send something new.");
    if (!owner.isCurrent()) throw Error("Sign in again to send this.");
    if (!retry) await AsyncStorage.setItem(slot, JSON.stringify(submission));
    if (!owner.isCurrent()) throw Error("Sign in again to send this.");
    const result = await send(submission, owner);
    await AsyncStorage.removeItem(slot);
    return result;
  } finally {
    inFlight.delete(slot);
    changed();
  }
}
export async function forgetSubmission(viewer: string, s: RoamSubmission) {
  const owner = pendingRoamOwner(viewer),
    slot = submissionPrefix(viewer) + submissionKey(s);
  if (inFlight.has(slot)) throw Error("This is already being sent. Wait a moment for the answer.");
  inFlight.add(slot);
  try {
    if (
      (await AsyncStorage.getItem(slot)) === JSON.stringify(s) &&
      owner.isCurrent()
    )
      await AsyncStorage.removeItem(slot);
  } finally {
    inFlight.delete(slot);
    changed();
  }
}
const prefix = (owner: string) =>
  "roam.pending.v1/" + encodeURIComponent(owner) + "/";
const inFlight = new Set<string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
export function watchRoamRecovery(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function pendingRoamOwner(expected?: string) {
  const owner = captureObservedOwnerSnapshot();
  if (!owner?.isCurrent() || (expected && expected !== owner.ownerId))
    throw new Error("Sign in to check this outing.");
  return owner;
}
export async function pendingRoamOutings(viewer: string) {
  const owner = pendingRoamOwner(viewer),
    start = prefix(viewer);
  const keys = await AsyncStorage.getAllKeys();
  if (!owner.isCurrent()) return [];
  return keys
    .filter((k) => k.startsWith(start) && !inFlight.has(k))
    .map((k) => k.slice(start.length));
}
async function perform<T>(
  outing: string,
  resolve: boolean,
  work: (key: string, owner: MessagingOwnerRequest) => Promise<T>,
  viewer?: string,
) {
  const owner = pendingRoamOwner(viewer),
    slot = prefix(owner.ownerId) + outing;
  if (inFlight.has(slot))
    throw new Error("An earlier step at this outing is still being checked. Wait a moment, then try again.");
  inFlight.add(slot);
  try {
    const saved = await AsyncStorage.getItem(slot);
    if (!owner.isCurrent()) throw new Error("Sign in to check this outing.");
    if (resolve && !saved)
      throw new Error("This has already been checked.");
    if (!resolve && saved)
      throw new Error(
        "An earlier step at this outing has no answer yet. Press \"Check interrupted request\" on this page first.",
      );
    const key = saved ?? uuid.v4();
    if (!resolve) await AsyncStorage.setItem(slot, key);
    if (!owner.isCurrent()) throw new Error("Sign in to check this outing.");
    const result = await work(key, owner);
    await AsyncStorage.removeItem(slot);
    return result;
  } catch (err) {
    // The server stored nothing for this new key, so there is no result to check and the person may try again.
    if (!resolve && (err as { nothingStored?: unknown } | null)?.nothingStored === true)
      await AsyncStorage.removeItem(slot).catch(() => {});
    throw err;
  } finally {
    inFlight.delete(slot);
    changed();
  }
}
export const sendDurableRoamAction = <T>(
  id: string,
  send: (key: string, owner: MessagingOwnerRequest) => Promise<T>,
) => perform(id, false, send);
export const resolveDurableRoamAction = <T>(
  viewer: string,
  id: string,
  read: (key: string, owner: MessagingOwnerRequest) => Promise<T>,
) => perform(id, true, read, viewer);
