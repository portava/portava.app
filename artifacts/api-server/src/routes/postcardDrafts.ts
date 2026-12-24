import { Router, type Request } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireUser } from '../lib/http.js';
import { getServiceClient } from '../lib/supabase.js';
import { isKillSwitchEngaged } from '../lib/featureFlags.js';
import { carriesPlace, heldColumns, holdsNewPosts } from '../lib/delayedPosting.js';
import { processTagging } from '../services/tagging/TaggingService.js';
type Client = NonNullable<ReturnType<typeof getServiceClient>>;
type Held = { visibility: 'public' | 'trip_only'; venue: string | null };
/**
 * "Use delayed posting by default", lib/delayedPosting. `publish_postcard_draft`
 * publishes at once, so a postcard that has to wait goes through it as private
 * and gets its audience together with the waiting state, in one write. Who may
 * see it is noted first: a publication that broke off in between is finished by
 * the next try. False: nothing has to wait. Null: not known, or not prepared.
 */
async function prepareHeldPostcard(sc: Client, actor: string, postId: string): Promise<Held | false | null> {
    const { data, error } = await sc.from('posts')
        .select('postcard_draft_state, postcard_requested_visibility, visibility, publish_after_exit, location_privacy_mode, location_name, location_city, location_country, location_lat, location_lng, location_place_id' as never)
        .eq('id', postId).eq('author_id', actor).maybeSingle();
    if (error)
        return null;
    const post = data as unknown as Record<string, any> | null;
    if (!post)
        return false;
    const isDraft = post.postcard_draft_state === 'draft';
    const venue = post.location_name ?? null;
    // Still 'none': the write that makes it wait has not happened.
    if (post.publish_after_exit === true && post.location_privacy_mode === 'none' && (isDraft || post.visibility === 'private')) {
        const noted = await sc.from('delayed_post_location_events').select('metadata').eq('post_id', postId).eq('event_type', 'created_pending').limit(1).maybeSingle();
        const visibility = (noted.data?.metadata as { visibility?: Held['visibility'] } | null)?.visibility;
        return noted.error || !visibility ? null : { visibility, venue };
    }
    const visibility = post.postcard_requested_visibility;
    if (!isDraft || !(visibility === 'public' || visibility === 'trip_only'))
        return false;
    const place = { locationName: venue, locationCity: post.location_city, locationCountry: post.location_country, locationLat: post.location_lat, locationLng: post.location_lng, locationPlaceId: post.location_place_id };
    if (!carriesPlace(place) || !(await holdsNewPosts(sc, actor)))
        return false;
    const noted = await sc.from('delayed_post_location_events').insert({ post_id: postId, user_id: actor, event_type: 'created_pending', metadata: { visibility } });
    if (noted.error)
        return null;
    const { data: ready, error: failed } = await sc.from('posts').update({ postcard_requested_visibility: 'private', publish_after_exit: true } as never)
        .eq('id', postId).eq('author_id', actor).eq('postcard_draft_state' as never, 'draft' as never).select('id');
    return failed || !ready?.length ? null : { visibility, venue };
}
async function holdPostcard(sc: Client, actor: string, postId: string, held: Held): Promise<boolean> {
    const { error } = await sc.from('posts').update({ ...heldColumns(held.venue), visibility: held.visibility, published_at: null })
        .eq('id', postId).eq('author_id', actor).eq('location_privacy_mode', 'none');
    return !error;
}
export async function publishPostcardDraft(sc: Client, actor: string, postId: string): Promise<{
    ok: boolean;
    error?: string;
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
    const { data: post } = await sc.from('posts').select('content').eq('id', postId).eq('author_id', actor).maybeSingle();
    if (post?.content)
        void processTagging({ content: post.content, sourceType: 'post', sourceId: postId, authorId: actor, db: sc }).catch(() => { });
    return { ok: true };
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
        res.json({ ok: true });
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
        // Cancellation withdraws the post immediately. Only the expiry worker
        // claims abandoned slots after signed PUTs expire. A completed source
        // becomes pending too, but carries a recovery snapshot and must survive.
        res.json({ ok: true, cleanup_pending: true });
    }));
    return router;
}
