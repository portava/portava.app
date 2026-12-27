import { Router, type Request } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireUser } from '../lib/http.js';
import { getServiceClient } from '../lib/supabase.js';
import { isKillSwitchEngaged } from '../lib/featureFlags.js';
import { carriesPlace, heldColumns, holdsNewPosts } from '../lib/delayedPosting.js';
import { syncPostPlace } from '../lib/places/postPlace.js'; import type { LocationPrivacyMode } from '../lib/postSchemas.js';
import { processTagging } from '../services/tagging/TaggingService.js';
type Client = NonNullable<ReturnType<typeof getServiceClient>>;
/** `mode`: what the draft was stored with, when that shows less than a post that waits (lib/newPostPlace). */
type Held = { mode?: LocationPrivacyMode; visibility: 'public' | 'trip_only'; venue: string | null; at: { lat: number | null; lng: number | null }; radius: number };
/** Kept with the draft of a layover that has ended: its author has left already. */
export const LAYOVER_ENDED = 'layover_ended';
/** The write that makes a published postcard wait has not happened. */
export const holdIsUnfinished = (post: { publish_after_exit?: unknown; location_privacy_mode?: unknown; visibility?: unknown }) =>
    post.publish_after_exit === true && post.location_privacy_mode === 'none' && post.visibility === 'private';
/**
 * "Use delayed posting by default", lib/delayedPosting. `publish_postcard_draft`
 * publishes at once, so a postcard that has to wait goes through it as private
 * and gets its audience together with the waiting state, in one write. Who may
 * see it is noted first: a publication that broke off in between is finished by
 * the next try. Until then its mode is 'none', which is how that try knows it;
 * nobody else sees it, and its own mode is noted as well. False: nothing has to wait. Null: not known, or not prepared.
 */
async function prepareHeldPostcard(sc: Client, actor: string, postId: string): Promise<Held | false | null> {
    const { data, error } = await sc.from('posts')
        .select('postcard_draft_state, postcard_requested_visibility, visibility, publish_after_exit, location_privacy_mode, location_name, location_city, location_country, location_lat, location_lng, location_place_id, geofence_radius_meters, delayed_location_reason' as never)
        .eq('id', postId).eq('author_id', actor).maybeSingle();
    if (error)
        return null;
    const post = data as unknown as Record<string, any> | null;
    if (!post)
        return false;
    const isDraft = post.postcard_draft_state === 'draft';
    const held = { venue: post.location_name ?? null, at: { lat: post.location_lat ?? null, lng: post.location_lng ?? null }, radius: post.geofence_radius_meters ?? 0 };
    if (holdIsUnfinished(post)) {
        const noted = await sc.from('delayed_post_location_events').select('metadata').eq('post_id', postId).eq('event_type', 'created_pending').limit(1).maybeSingle();
        const { visibility, mode } = (noted.data?.metadata ?? {}) as Partial<Pick<Held, 'visibility' | 'mode'>>;
        return noted.error || !visibility ? null : { visibility, mode, ...held };
    }
    const visibility = post.postcard_requested_visibility;
    if (!isDraft || !(visibility === 'public' || visibility === 'trip_only'))
        return false;
    if (post.delayed_location_reason === LAYOVER_ENDED)
        return false;
    const place = { locationName: held.venue, locationCity: post.location_city, locationCountry: post.location_country, locationLat: post.location_lat, locationLng: post.location_lng, locationPlaceId: post.location_place_id };
    if (!carriesPlace(place) || !(await holdsNewPosts(sc, actor)))
        return false;
    const mode = post.location_privacy_mode === 'none' ? undefined : post.location_privacy_mode as LocationPrivacyMode;
    const noted = await sc.from('delayed_post_location_events').insert({ post_id: postId, user_id: actor, event_type: 'created_pending', metadata: { visibility, ...(mode ? { mode } : {}) } });
    if (noted.error)
        return null;
    const { data: ready, error: failed } = await sc.from('posts').update({ postcard_requested_visibility: 'private', publish_after_exit: true, location_privacy_mode: 'none' } as never)
        .eq('id', postId).eq('author_id', actor).eq('postcard_draft_state' as never, 'draft' as never).select('id');
    return failed || !ready?.length ? null : { visibility, mode, ...held };
}
async function holdPostcard(sc: Client, actor: string, postId: string, held: Held): Promise<boolean> {
    const { error } = await sc.from('posts').update({ ...heldColumns(held.venue, held.at, held.radius), ...(held.mode ? { location_privacy_mode: held.mode } : {}), visibility: held.visibility, published_at: null })
        .eq('id', postId).eq('author_id', actor).eq('location_privacy_mode', 'none').eq('post_status', 'published'); // one that was put under review meanwhile stays there
    return !error;
}
export async function publishPostcardDraft(sc: Client, actor: string, postId: string): Promise<{
    ok: boolean;
    error?: string;
    postStatus?: string;
}> {
    const held = await prepareHeldPostcard(sc, actor, postId);
    if (held === null)
        return { ok: false, error: 'unavailable' };
    const { data, error } = await sc.rpc('publish_postcard_draft' as never, { p_actor: actor, p_post: postId } as never);
    if (error)
        return { ok: false, error: 'unavailable' };
    const result = data as unknown as {
        ok?: boolean;
        error?: string;
    } | null;
    if (!result?.ok)
        return { ok: false, error: result?.error ?? 'unavailable' };
    if (held && !await holdPostcard(sc, actor, postId, held))
        return { ok: false, error: 'unavailable' };
    await syncPostPlace(sc, postId); // published: from now on it may add its place, or stands behind the one it was matched to. One that waits: when it is released
    const { data: after, error: unread } = await sc.from('posts').select('content, post_status, postcard_requested_visibility' as never).eq('id', postId).eq('author_id', actor).maybeSingle();
    if (unread)
        return { ok: false, error: 'unavailable' }; // it may be held; asked again, the publication answers the same
    const post = after as unknown as { content: string | null; post_status: string | null; postcard_requested_visibility: string | null } | null;
    // Publishing uses up whom a draft is for. If it still says so, a moderator holds it and it has not been published
    // (decideAboutPost, routes/adminMedia). The app keeps the draft on this word, and deletes it on any other refusal.
    if (post?.postcard_requested_visibility)
        return { ok: false, error: 'held_for_review' };
    // One that waits: when it is published (lib/postReleaseEffects).
    if (post?.content && post.post_status === 'published')
        void processTagging({ content: post.content, sourceType: 'post', sourceId: postId, authorId: actor, db: sc }).catch(() => { });
    return { ok: true, ...(post?.post_status ? { postStatus: post.post_status } : {}) };
}
export function postcardDraftRouter(onPublished: (sc: Client, postId: string, user: {
    id: string;
}, req: Request) => Promise<unknown>) {
    const router = Router();
    router.post('/postcards/:id/publish', asyncHandler(async (req, res) => {
        const auth = await requireUser(req, res);
        if (!auth)
            return;
        if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) {
            res.status(400).json({ error: 'invalid_payload' });
            return;
        }
        const sc = getServiceClient();
        if (!sc) {
            res.status(503).json({ error: 'unavailable' });
            return;
        }
        if (await isKillSwitchEngaged(sc, 'disable_posting')) {
            res.status(503).json({ error: 'feature_disabled' });
            return;
        }
        const result = await publishPostcardDraft(sc, auth.user.id, req.params.id);
        if (!result.ok) {
            res.status(result.error === 'unavailable' ? 503 : 409).json(result);
            return;
        }
        await onPublished(sc, req.params.id, auth.user, req);
        res.json({ ok: true, ...(result.postStatus ? { postStatus: result.postStatus } : {}) });
    }));
    router.delete('/postcards/:id/draft', asyncHandler(async (req, res) => {
        const auth = await requireUser(req, res);
        if (!auth)
            return;
        if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) {
            res.status(400).json({ error: 'invalid_payload' });
            return;
        }
        const sc = getServiceClient();
        if (!sc) {
            res.status(503).json({ error: 'unavailable' });
            return;
        }
        const { data, error } = await sc.rpc('cancel_postcard_draft' as never, { p_actor: auth.user.id, p_post: req.params.id } as never);
        const result = data as unknown as {
            ok?: boolean;
            absent?: boolean;
        } | null;
        if (error || !result?.ok) {
            res.status(503).json({ error: 'cleanup_pending' });
            return;
        }
        if (result.absent) {
            res.json({ ok: true });
            return;
        }
        // Also a postcard that was already out can be withdrawn here. The exact place
        // only it had added goes with it, and until it has, the app asks again.
        if (!(await syncPostPlace(sc, req.params.id)).ok) {
            res.status(503).json({ error: 'cleanup_pending' });
            return;
        }
        // Cancellation withdraws the post immediately. Only the expiry worker
        // claims abandoned slots after signed PUTs expire. A completed source
        // becomes pending too, but carries a recovery snapshot and must survive.
        res.json({ ok: true, cleanup_pending: true });
    }));
    return router;
}
