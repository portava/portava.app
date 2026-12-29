/**
 * The phone's share sheet for the link of a post. The server is asked first, as ShareSheet does: who may see the post can
 * have changed since it was drawn. A button shows that with `usePostLinkCheck`.
 */
import { useSyncExternalStore } from 'react';
import { Share } from 'react-native';
import { canonicalUrl } from '../constants/canonicalUrl.ts';
import { captureSameLogin } from '../services/observedOwnerSnapshot.ts';
import { capturePostShare } from '../services/posts.ts';
import { withLink } from './shareLink.ts';
import { showAlert } from './showAlert.ts';

type Check = { postId: string; isCurrent: () => boolean };
let running: Check | null = null; // one at a time: a press on another post takes its place
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const isRunning = (postId: string) => running?.postId === postId && running.isCurrent();
function setRunning(check: Check | null) {
  running = check;
  listeners.forEach((listener) => listener());
}

/** True while the server is asked whether the link of this post may be shared. */
export function usePostLinkCheck(postId: string): boolean {
  const snapshot = () => isRunning(postId);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** True when this press shared the link. A further press during the check waits for the share sheet of the first one. */
export async function sharePostLink(postId: string, text: string): Promise<boolean> {
  if (isRunning(postId)) return false;
  const check = { postId, isCurrent: captureSameLogin() };
  setRunning(check);
  let permission = capturePostShare(postId);
  let allowed = !!permission && await permission.check(false);
  // An unfollow, block or mute answered meanwhile: what the server said may be from before it. Asked once more.
  if (permission && !permission.isCurrent() && running === check && check.isCurrent()) {
    permission = capturePostShare(postId);
    allowed = !!permission && await permission.check(false);
  }
  if (running !== check) return false;
  setRunning(null);
  if (!check.isCurrent()) return false; // signed out, or another login
  if (!allowed) {
    showAlert('Sharing unavailable', 'This post could not be shared. Check your connection or reopen the post.');
    return false;
  }
  try {
    const result = await Share.share(withLink(text, canonicalUrl(`/posts/${postId}`)));
    return result.action !== Share.dismissedAction;
  } catch {
    return false; // dismissed in a browser, or sharing is not available
  }
}
