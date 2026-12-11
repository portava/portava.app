import AsyncStorage from "@react-native-async-storage/async-storage";
import { uuid } from "expo-modules-core";
import {
  captureObservedOwnerSnapshot,
  type MessagingOwnerRequest,
} from "./observedOwnerSnapshot.ts";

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
    throw new Error("This outing request is still being checked.");
  inFlight.add(slot);
  try {
    const saved = await AsyncStorage.getItem(slot);
    if (!owner.isCurrent()) throw new Error("Sign in to check this outing.");
    if (resolve && !saved)
      throw new Error("This interruption has already been checked.");
    if (!resolve && saved)
      throw new Error(
        "Check the interrupted request before sending another action.",
      );
    const key = saved ?? uuid.v4();
    if (!resolve) await AsyncStorage.setItem(slot, key);
    if (!owner.isCurrent()) throw new Error("Sign in to check this outing.");
    const result = await work(key, owner);
    await AsyncStorage.removeItem(slot);
    return result;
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
