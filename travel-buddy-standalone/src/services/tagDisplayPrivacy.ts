import { currentDiscoveryScope, onDiscoveryScopeChange } from './discoveryViewerScope.ts';

interface DisplayState {
  grant: string | null;
  ownerId: string | null;
  ownTagsVisible: boolean;
  removedRows: ReadonlySet<string>;
}

function currentOwner(): string | null {
  const key = currentDiscoveryScope().viewer;
  return key?.startsWith('u:') ? key.slice(2) : null;
}

function initialState(): DisplayState {
  return { grant: null, ownerId: currentOwner(), ownTagsVisible: false, removedRows: new Set() };
}

let state = initialState();
let ownerSession = {};
let version = 0;
let saving = false;
const listeners = new Set<() => void>();

function publish(next: DisplayState) {
  state = next;
  for (const listener of listeners) listener();
}

onDiscoveryScopeChange(() => {
  if (currentOwner() === state.ownerId) return;
  ownerSession = {};
  version++;
  saving = false;
  publish(initialState());
});

export function subscribeTagDisplay(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const tagDisplayState = () => state;

export function setTagDisplayGrant(viewer: string, grant: string | null) {
  if (state.ownerId === viewer && grant !== state.grant) publish({ ...state, grant });
}

export function tagMayDisplay(tag: { type: string; id: string; tagRowId?: string; displayGrant?: string }, display = state): boolean {
  if (tag.type !== 'user') return true;
  const firstSession = receivedBy.get(tag);
  if (firstSession && firstSession !== ownerSession) return false;
  receivedBy.set(tag, ownerSession);
  return !!display.ownerId && !!display.grant && tag.displayGrant === display.grant && !expiredMentions.has(tag) && (tag.id !== display.ownerId || display.ownTagsVisible) && !(tag.tagRowId && display.removedRows.has(tag.tagRowId));
}

/** Tie a result to the account and write generation that issued the request. */
export function readOwnTagChoice() {
  const session = ownerSession;
  const at = version;
  return (choice: unknown) => {
    if (session !== ownerSession || at !== version || saving || !state.ownerId) return;
    const visible = ['anyone', 'interacted', 'friends_only', 'approval_required'].includes(String(choice));
    if (visible !== state.ownTagsVisible) publish({ ...state, ownTagsVisible: visible });
  };
}

export function changeOwnTagChoice(hide: boolean) {
  const session = ownerSession;
  const at = ++version;
  const previous = state.ownTagsVisible;
  saving = true;
  if (hide && previous) publish({ ...state, ownTagsVisible: false });
  return (accepted: boolean) => {
    if (session !== ownerSession || at !== version) return;
    saving = false;
    version++;
    const visible = accepted ? !hide : previous;
    if (visible !== state.ownTagsVisible) publish({ ...state, ownTagsVisible: visible });
  };
}

export function removeTagFromDisplay(id: string) {
  const session = ownerSession;
  return () => {
    if (session !== ownerSession || !state.ownerId || state.removedRows.has(id)) return;
    publish({ ...state, removedRows: new Set([...state.removedRows, id]) });
  };
}

const expiredMentions = new WeakSet<object>();
const receivedBy = new WeakMap<object, object>();

/** A cached response has no authority to reactivate a link during revalidation. */
export function expireTagLists(lists: readonly (readonly { type: string }[] | undefined)[]): boolean {
  let found = false;
  for (const list of lists) for (const tag of list ?? []) {
    if (tag.type === 'user') { found = true; expiredMentions.add(tag); }
  }
  if (found) publish({ ...state });
  return found;
}

export function withoutCachedUserTags<T extends { type: string }>(tags: T[] | undefined): T[] | undefined {
  return tags?.filter(tag => tag.type !== 'user');
}

/** Equal-length placeholders preserve the offsets of unrelated live hashtags. */
export function redactCachedMentions<T extends string | null | undefined>(
  text: T, tags?: readonly { type: string; matchToken: string; startChar: number; endChar: number }[],
): T {
  if (!text || !tags?.length) return text;
  let safe: string = text;
  for (const tag of tags) {
    if (tag.type !== 'user' || tag.startChar < 0 || tag.endChar > text.length) continue;
    const piece = text.slice(tag.startChar, tag.endChar);
    if (piece.toLowerCase() !== ('@' + tag.matchToken).toLowerCase()) continue;
    safe = safe.slice(0, tag.startChar) + '•'.repeat(piece.length) + safe.slice(tag.endChar);
  }
  return safe as T;
}
