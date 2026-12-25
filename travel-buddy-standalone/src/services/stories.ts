import { fetchOwnedApi, ownedApiEndpoint, requestNotSent } from './ownedApiRequest.ts';
import { captureMessagingOwnerRequest, messagingOwnerToken, type MessagingOwnerRequest } from './messagingOwnerRequest.ts';
/**
 * Stories service — wraps /api/stories and /api/users/me/close-friends endpoints.
 */
import { freshToken as freshApiToken } from './apiToken.ts';

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

export type StoryVisibility =
  | 'public'
  | 'friends_only'
  | 'close_friends'
  | 'trip_crew'
  | 'circle_only'
  | 'custom';

export interface StoryAuthor {
  userId: string;
  handle: string | null;
  name: string | null;
  avatarUrl: string | null;
  /** True when the author holds verified traveler status. */
  verified?: boolean;
}

export interface Story {
  id: string;
  owner_id: string;
  media_url: string;
  media_type: string;
  caption: string | null;
  visibility: StoryVisibility;
  close_friends_only: boolean;
  trip_id: string | null;
  expires_at: string;
  state: string;
  hide_viewer_list: boolean;
  created_at: string;
  viewedByMe?: boolean;
}

export interface StoryFeedUser extends StoryAuthor {
  stories: Story[];
  hasUnviewed: boolean;
}

export interface StoryFeedResult {
  ok: true;
  users: StoryFeedUser[];
}

export interface StoryViewer {
  userId: string;
  handle: string | null;
  name: string | null;
  avatarUrl: string | null;
  viewedAt: string;
  verified?: boolean;
}

export interface ViewersResult {
  ok: true;
  hidden: boolean;
  viewers: StoryViewer[];
  total: number;
}

export interface CloseFriend {
  userId: string;
  handle: string | null;
  name: string | null;
  avatarUrl: string | null;
  addedAt: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

async function authHeader(): Promise<Record<string, string>> {
  const token = await freshApiToken();
  if (!token) return {};
  return { Authorization: `Bearer ${token}` };
}

/**
 * Upload a local media URI through the canonical server-side processing
 * pipeline (POST /api/media/upload) and return the storage URL.
 *
 * Routing through the API server ensures EXIF/GPS metadata is stripped and
 * images are re-encoded before storage, matching the privacy guarantees of
 * the main post-media path. A direct client-to-bucket write bypasses this
 * processing and leaves raw originals (potentially carrying capture
 * coordinates) permanently retrievable at a guessable public URL.
 *
 * Returns null on failure (caller shows error).
 */
export async function uploadStoryMedia(localUri: string, mediaType: string, owner = captureMessagingOwnerRequest()): Promise<string | null> {
  if (!owner?.isCurrent()) return null;
  try {
    const endpoint = ownedApiEndpoint('/api/media/upload');
    const token = await messagingOwnerToken(owner);
    if (!token || !owner.isCurrent()) return null;
    const uri = await videoUriForUpload(localUri, mediaType.startsWith('video/'));
    const uploadRes = await postLocalBinary(endpoint.href, uri,
      { 'Content-Type': mediaType, Authorization: `Bearer ${token}` }, { isCurrent: owner.isCurrent });
    if (!owner.isCurrent() || uploadRes.status !== 201 || !uploadRes.ok) return null;
    const json = await uploadRes.json();
    if (!owner.isCurrent() || typeof json?.path !== 'string' || !json.path.startsWith(owner.ownerId + '/')
      || json.url !== 'post-media/' + json.path) return null;
    if (mediaType.startsWith('video/')) {
      const { extract, postPoster } = deviceGeneralPosterDeps(endpoint.origin, token, extractVideoPoster,
        (url, frame, headers) => postLocalBinary(url, frame, headers, { isCurrent: owner.isCurrent }));
      void attachPosterInBackground(json.path, localUri, token, { extract, postPoster });
    }
    return json.url;
  } catch {
    return null;
  }
}

// ── Feed ──────────────────────────────────────────────────────────────────────

export async function getStoriesFeed(): Promise<StoryFeedResult | { ok: false; message: string }> {
  try {
    const res = await fetchOwnedApi('/api/stories/feed');
    if (!res.ok || res.status !== 200) return { ok: false, message: tr('stories.storiesCouldNotLoaded') };
    const json = await res.json();
    if (!Array.isArray(json?.users) || !json.users.every((u: StoryFeedUser) =>
      !!u?.userId && Array.isArray(u.stories) && u.stories.every(s => s?.owner_id === u.userId))) {
      return { ok: false, message: tr('stories.storiesCouldNotRead') };
    }
    return { ok: true, users: json.users };
  } catch {
    return { ok: false, message: tr('stories.pleaseCheckSignTryAgain') };
  }
}

// ── Single story ──────────────────────────────────────────────────────────────

/** This endpoint also records a viewer. Never call it for prefetch or a feed preview. */
export async function getStory(id: string, expectedAuthor?: string, isCurrent?: () => boolean):
  Promise<{ ok: true; story: Story } | { ok: false; message: string; unavailable?: boolean }> {
  const failure = { ok: false as const, message: tr('stories.couldNotVerifyStory') };
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return failure;
  try {
    const res = await fetchOwnedApi('/api/stories/' + id, { isCurrent });
    if (res.status === 403 || res.status === 404) return { ...failure, unavailable: true };
    if (!res.ok || res.status !== 200) return failure;
    const story = await res.json();
    if (story?.id !== id || !story.owner_id || (expectedAuthor && story.owner_id !== expectedAuthor)
      || story.state !== 'active' || !(Date.parse(story.expires_at) > Date.now())) return failure;
    return { ok: true, story };
  } catch {
    return failure;
  }
}

// ── Create story ──────────────────────────────────────────────────────────────

export interface CreateStoryInput {
  mediaUrl: string;
  mediaType: string;
  caption?: string | null;
  visibility?: StoryVisibility;
  closeFriendsOnly?: boolean;
  tripId?: string | null;
  hideViewerList?: boolean;
}

/** The upload path identifies the file, never a grant to publish it to a
 * different audience. Both the write and any later read must match. */
function matchesPublication(row: unknown, input: CreateStoryInput, owner: MessagingOwnerRequest): row is Story {
  const s = row as Record<string, unknown> | null;
  return !!s && typeof s.id === 'string' && !!s.id.trim() && s.owner_id === owner.ownerId
    && s.media_url === input.mediaUrl && s.media_type === input.mediaType && s.caption === (input.caption ?? null)
    && s.visibility === (input.visibility ?? 'public') && s.close_friends_only === (input.closeFriendsOnly ?? false)
    && s.hide_viewer_list === (input.hideViewerList ?? false) && s.trip_id === (input.tripId ?? null)
    && s.event_id === null && s.place_id === null && s.state === 'active'
    && Array.isArray(s.hidden_user_ids) && !s.hidden_user_ids.length
    && Array.isArray(s.allowed_user_ids) && !s.allowed_user_ids.length
    && typeof s.expires_at === 'string' && Date.parse(s.expires_at) > Date.now();
}

/** `operationId` names this share. The server publishes it once, however often it arrives. */
export async function createStory(input: CreateStoryInput, owner = captureMessagingOwnerRequest(), operationId?: string): Promise<
  { ok: true; story: Story } | { ok: false; message: string; uncertain?: boolean; /** This request never left the phone. */ notSent?: true }
> {
  if (!owner?.isCurrent()) return { ok: false, message: tr('stories.signAgainBeforePostingStory') };
  const uncertain = { ok: false, uncertain: true, message: tr('stories.publicationCouldNotConfirmed') } as const;
  try {
    const res = await fetchOwnedApi('/api/stories', {
      owner, method: 'POST',
      body: {
        mediaUrl: input.mediaUrl,
        mediaType: input.mediaType,
        caption: input.caption ?? null,
        visibility: input.visibility ?? 'public',
        closeFriendsOnly: input.closeFriendsOnly ?? false,
        tripId: input.tripId ?? null,
        hideViewerList: input.hideViewerList ?? false,
        operationId,
      },
    });
    const story = await res.json();
    if (!owner.isCurrent()) return uncertain;
    if (res.ok && res.status === 201 && matchesPublication(story, input, owner)) return { ok: true, story };
    // Final too: this share was published before and is over, or it was cancelled. A
    // conflict is not listed, because the upload may still be live as another Story.
    const settled = res.status === 409 && ['story_already_shared', 'story_share_cancelled'].includes(story?.error);
    if (settled || (!res.ok && [400, 401, 403, 413, 429].includes(res.status) && typeof story?.error === 'string')) {
      return { ok: false, message: typeof story.message === 'string' ? story.message : tr('stories.storyRefusedCheckDraftTryAgain') };
    }
  } catch (error) { if (requestNotSent(error)) return { ...uncertain, notSent: true }; /* Otherwise the server may have committed before the connection ended. */ }
  return uncertain;
}

/** Read only. A missing, truncated or ambiguous result never authorizes a second POST. 'no_answer': no list of the stories came, so nothing was looked for. */
export async function confirmStoryPublication(input: CreateStoryInput, owner: MessagingOwnerRequest): Promise<Story | 'no_answer' | null> {
  if (!owner.isCurrent()) return null;
  const upload = storyUploadRef(input, owner);
  if (!upload) return null;
  const mine = await getMyStories(owner, upload); if (owner.isCurrent() && !mine.ok && mine.noAnswer) return 'no_answer';
  if (!owner.isCurrent() || !mine.ok || mine.user.userId !== owner.ownerId || mine.user.stories.length >= 100) return null;
  const candidates = mine.user.stories.filter(row => row?.media_url === input.mediaUrl);
  return candidates.length === 1 && matchesPublication(candidates[0], input, owner) ? candidates[0]! : null;
}

/**
 * Ask for the final answer to an unconfirmed share. 'cancelled' means that it can never
 * publish, even if the first request is still on its way. 'shared' means that it did.
 * Null means that there is no answer, and the warning must stay.
 */
export async function cancelStoryPublication(operationId: string, input: CreateStoryInput, owner: MessagingOwnerRequest): Promise<'cancelled' | 'shared' | null> {
  if (!owner.isCurrent()) return null;
  try {
    const res = await fetchOwnedApi('/api/stories/publication/cancel', {
      owner, method: 'POST', body: { operationId, mediaUrl: input.mediaUrl },
    });
    if (res.status !== 200) return null;
    const outcome = (await res.json())?.outcome;
    return owner.isCurrent() && (outcome === 'cancelled' || outcome === 'shared') ? outcome : null;
  } catch { return null; }
}

export function storyUploadRef(input: CreateStoryInput, owner: MessagingOwnerRequest) {
  const prefix = 'post-media/' + owner.ownerId + '/';
  if (typeof input.mediaUrl !== 'string' || !input.mediaUrl.startsWith(prefix)) return null;
  const upload = input.mediaUrl.slice(prefix.length);
  return /^(?:capture-stamps\/)?[A-Za-z0-9_-]{1,128}\.[A-Za-z0-9]{1,10}$/.test(upload) ? upload : null;
}

// ── Delete story ──────────────────────────────────────────────────────────────

export async function deleteStory(id: string): Promise<{ ok: boolean; message?: string }> {
  try {
    const headers = await authHeader();
    const res = await fetch(`${apiBase()}/api/stories/${id}`, { method: 'DELETE', headers });
    return res.status === 204 ? { ok: true } : { ok: false, message: (await res.json().catch(() => null))?.message }; // the server's reason, in the person's language
  } catch (e: any) {
    return { ok: false, message: networkText(e) };
  }
}

// ── Viewers ───────────────────────────────────────────────────────────────────

export async function getViewers(storyId: string): Promise<ViewersResult | { ok: false; message: string }> {
  const unavailable = { ok: false as const, message: tr('stories.viewersCouldNotLoaded') };
  try {
    const res = await fetchOwnedApi(`/api/stories/${encodeURIComponent(storyId)}/viewers`);
    if (res.status !== 200) return unavailable;
    const data = await res.json();
    if (data?.hidden === true) return { ok: true, hidden: true, viewers: [], total: 0 };
    if (data?.hidden !== false || !Array.isArray(data.viewers) ||
        !data.viewers.every((viewer: StoryViewer) => typeof viewer?.userId === 'string' && viewer.userId.trim() &&
          typeof viewer.handle === 'string' && viewer.handle.trim() && typeof viewer.viewedAt === 'string' &&
          Number.isFinite(Date.parse(viewer.viewedAt)))) return unavailable;
    return { ok: true, hidden: false, viewers: data.viewers, total: data.viewers.length };
  } catch { return unavailable; }
}

// ── Reactions ─────────────────────────────────────────────────────────────────

export async function reactToStory(storyId: string, emoji: string): Promise<{ ok: boolean }> {
  try {
    const res = await fetchOwnedApi(`/api/stories/${encodeURIComponent(storyId)}/react`, {
      method: 'POST', body: { emoji },
    });
    return { ok: res.status === 200 && (await res.json())?.ok === true };
  } catch { return { ok: false }; }
}

// ── Replies ───────────────────────────────────────────────────────────────────

export async function replyToStory(storyId: string, message: string, owner = captureMessagingOwnerRequest()): Promise<{ ok: boolean }> {
  if (!owner?.isCurrent()) return { ok: false };
  try {
    const res = await fetchOwnedApi(`/api/stories/${encodeURIComponent(storyId)}/reply`, {
      owner, method: 'POST', body: { message },
    });
    if (res.status !== 201) return { ok: false };
    const reply = await res.json();
    return { ok: owner.isCurrent() && typeof reply?.id === 'string' && !!reply.id.trim() &&
      reply.story_id === storyId && reply.user_id === owner.ownerId && reply.message === message };
  } catch { return { ok: false }; }
}

// ── Save to highlight ─────────────────────────────────────────────────────────

export async function saveToHighlight(storyId: string): Promise<
  { ok: true; highlightId: string; linked?: false } | { ok: false; message: string }
> {
  const failed = { ok: false as const, message: tr('stories.couldNotConfirmSaveCheckHighlightsBefore') };
  try {
    // The story can create only one highlight. Keep the same command on retry
    // even after the app restarts or a reply is lost between create and link.
    const res = await fetchOwnedApi(`/api/stories/${encodeURIComponent(storyId)}/save-to-highlight`, {
      method: 'POST', body: {}, headers: { 'Idempotency-Key': `story-highlight:${storyId}` },
    });
    const data = await res.json();
    if (res.status === 409 && typeof data?.message === 'string') return { ok: false, message: data.message };
    if (![200, 201].includes(res.status) || typeof data?.highlightId !== 'string' || !data.highlightId.trim()) return failed;
    return { ok: true, highlightId: data.highlightId, ...(data.linked === false ? { linked: false as const } : {}) };
  } catch { return failed; }
}

// ── Close Friends ─────────────────────────────────────────────────────────────

export async function getCloseFriends(): Promise<{ ok: true; closeFriends: CloseFriend[] } | { ok: false; message: string }> {
  try {
    const headers = await authHeader();
    const res = await fetch(`${apiBase()}/api/users/me/close-friends`, { headers });
    if (!res.ok) return { ok: false, message: `HTTP ${res.status}` };
    return { ok: true, ...(await res.json()) };
  } catch (e: any) {
    return { ok: false, message: networkText(e) };
  }
}

export async function addCloseFriend(userId: string): Promise<{ ok: boolean; message?: string }> {
  try {
    const headers = { ...(await authHeader()), 'Content-Type': 'application/json' };
    const res = await fetch(`${apiBase()}/api/users/me/close-friends`, {
      method: 'POST', headers, body: JSON.stringify({ userId }),
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      return { ok: false, message: j.message ?? `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, message: networkText(e) };
  }
}

export async function removeCloseFriend(userId: string): Promise<{ ok: boolean }> {
  try {
    const headers = await authHeader();
    const res = await fetch(`${apiBase()}/api/users/me/close-friends/${userId}`, {
      method: 'DELETE', headers,
    });
    return { ok: res.status === 204 };
  } catch { return { ok: false }; }
}

// §37 (census-media §22): a story video gets its poster, attached in the
// background. Imported at the TAIL so no line above moves; ESM hoists it.
import { postLocalBinary } from './media/postLocalBinary.ts';
import { extractVideoPoster } from './media/mediaProcessing.ts';
import { attachPosterInBackground, deviceGeneralPosterDeps } from './media/generalVideoPoster.ts';
// §37 MD282 (census-media §37): the device compression seam. At the TAIL for the same reason.
import { videoUriForUpload } from './media/videoCompression.ts'; import { tr } from '../i18n/index.ts'; import { networkText } from '../lib/tripEventWords.ts';

// ── Your own live stories (PLAT-F33) ──────────────────────────────────────────
// GET /me/stories. The feed never includes the viewer's own stories, so this is
// how the owner opens the story they posted (and reaches save-to-highlight).
// Appended at the foot so no cited line above moves.
export async function getMyStories(owner = captureMessagingOwnerRequest(), upload?: string): Promise<{ ok: true; user: StoryFeedUser } | { ok: false; disabled: boolean; message: string; /** No list came: the request was not sent, was refused or failed, or its reply cannot be read. */ noAnswer?: true }> {
  try {
    if (!owner?.isCurrent()) return { ok: false, disabled: false, message: tr('stories.pleaseSignInAgain') };
    const res = await fetchOwnedApi('/api/me/stories', { owner, headers: upload ? { 'X-Story-Upload': upload } : undefined });
    const j = await res.json().catch(() => null) as { error?: string; message?: string; author?: StoryAuthor; stories?: Story[] } | null;
    if (!res.ok) return { ok: false, disabled: j?.error === 'feature_disabled', noAnswer: true, message: j?.message ?? tr('stories.yourStoriesCouldNotLoaded') };
    if (res.status !== 200 || !owner.isCurrent() || j?.author?.userId !== owner.ownerId || !Array.isArray(j.stories)
        || j.stories.some(row => row?.owner_id !== owner.ownerId)) return { ok: false, disabled: false, noAnswer: true, message: tr('stories.yourStoriesCouldNotRead') };
    return { ok: true, user: { ...j.author, stories: j.stories, hasUnviewed: false } };
  } catch {
    return { ok: false, disabled: false, noAnswer: true, message: tr('stories.youAppearOfflineCheckConnectionTryAgain') };
  }
}
