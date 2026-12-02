import { currentDiscoveryScope, onDiscoveryScopeChange } from './discoveryViewerScope.ts';

interface DisplayState {
  ownerId: string | null;
  ownTagsVisible: boolean;
  removedRows: ReadonlySet<string>;
}

function currentOwner(): string | null {
  const key = currentDiscoveryScope().viewer;
  return key?.startsWith('u:') ? key.slice(2) : null;
}

function initialState(): DisplayState {
  return { ownerId: currentOwner(), ownTagsVisible: false, removedRows: new Set() };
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

export function tagMayDisplay(tag: { type: string; id: string; tagRowId?: string }, display = state): boolean {
  if (tag.type !== 'user') return true;
  const firstSession = receivedBy.get(tag);
  if (firstSession && firstSession !== ownerSession) return false;
  receivedBy.set(tag, ownerSession);
  return !expiredMentions.has(tag) && (tag.id !== display.ownerId || display.ownTagsVisible) && !(tag.tagRowId && display.removedRows.has(tag.tagRowId));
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
