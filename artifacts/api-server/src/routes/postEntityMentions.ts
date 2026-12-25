import type { Request } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { enrichSpans } from '../lib/enrichSpans.js';
import { postPlaceWithheld, type CreatePostInput } from '../lib/postSchemas.js';
import { governDiscoveryPlaces } from '../lib/discoveryPlaceGovernance.js';
import { readBlockExclusions } from '../lib/exclusionSet.js';
import { isKillSwitchEngaged } from '../lib/featureFlags.js';
import { BROWSE_STATES, visibleMentionEvents } from './events.js';

type Mention = NonNullable<CreatePostInput['entityMentions']>[number];
type Post = { id: string; content?: string | null; author_id?: string; location_privacy_mode?: string | null };
const keyOf = (m: Mention) => m.type + ':' + m.id;

export async function currentMentionPlaces(sc: SupabaseClient, ids: string[]) {
  if (!ids.length) return [];
  const { data, error } = await sc.from('discovery_places').select('id,name,city,place_type')
    .in('id', ids).eq('status', 'active').limit(ids.length);
  if (error || !Array.isArray(data)) throw new Error('Place read unavailable');
  const visible = await governDiscoveryPlaces(sc, data, row => row.id);
  if (!visible.readable) throw new Error('Place visibility unavailable');
  return visible.rows;
}

// Resolve only the selected IDs. A title search cannot distinguish two events
// with the same name. Writes and feed reads use the same current audience.
async function currentNames(sc: SupabaseClient, req: Request, viewer: string, refs: Mention[]) {
  const names = new Map<string,string>();
  const ids = (kind: Mention['type']) => [...new Set(refs.filter(m => m.type === kind).map(m => m.id))];
  async function events(batch: string[]) {
    const { data, error } = await sc.from('events')
      .select('id,title,host_id,visibility,state,circle_id,trip_id,verified_only,trust_score_min,age_min,age_max')
      .in('state', BROWSE_STATES).in('id', batch).limit(batch.length);
    if (error || !Array.isArray(data)) throw new Error('Events read unavailable');
    if (!data.length) return;
    const blocks = await readBlockExclusions(sc, viewer, { among: data.map(e => e.host_id).filter(Boolean) }); // one event without a host, and the read was refused for all of them
    const rows = await visibleMentionEvents(req, sc, { id: viewer }, data, blocks);
    for (const e of rows) names.set('event:' + e.id, e.title);
  }
  async function places(batch: string[]) {
    for (const p of await currentMentionPlaces(sc, batch)) names.set('place:' + p.id, p.name);
  }
  async function resolve(list: string[], read: (batch: string[]) => Promise<void>) {
    for (let i = 0; i < list.length; i += 100) {
      try { await read(list.slice(i, i + 100)); }
      catch { req.log.warn('An entity mention batch was withheld'); }
    }
  }
  await Promise.all([resolve(ids('event'), events), resolve(ids('place'), places)]);
  return names;
}

function matches(content: string, m: Mention, names: Map<string,string>) {
  const name = names.get(keyOf(m));
  return !!name && m.startChar >= 0 && m.endChar <= content.length &&
    content.slice(m.startChar, m.endChar) === '@' + name;
}

export async function checkPostMentions(sc: SupabaseClient, req: Request, authorId: string, post: CreatePostInput) {
  const refs = post.entityMentions;
  if (!refs?.length) return 'ok';
  if (await isKillSwitchEngaged(sc, 'disable_tagging')) return 'disabled';
  // Exercise the existing schema receipt guard before publishing a post with
  // links. Ordinary text posts do not depend on the new relation.
  const probe = await sc.from('post_entity_mentions').select('post_id,start_char').limit(0);
  if (probe.error || !Array.isArray(probe.data)) return 'unavailable';
  const names = await currentNames(sc, req, authorId, refs);
  return refs.every((m, i) => (!i || refs[i - 1]!.endChar <= m.startChar) &&
    matches(post.content, m, names)) ? 'ok' : 'invalid';
}

export async function savePostMentions(sc: SupabaseClient, postId: string, refs: Mention[]) {
  const { error, data } = await sc.from('post_entity_mentions').insert(refs.map(m => ({
    post_id: postId, start_char: m.startChar, end_char: m.endChar,
    event_id: m.type === 'event' ? m.id : null, place_id: m.type === 'place' ? m.id : null,
  }))).select('post_id,start_char');
  return !error && Array.isArray(data) && data.length === refs.length &&
    refs.every(m => data.some(r => r.post_id === postId && r.start_char === m.startChar));
}

// An acknowledged publication can be retried after the first response was
// lost. Report the original saved links without adding or changing any rows.
export async function savedMentionReceipt(sc: SupabaseClient, postId: string, refs: Mention[]) {
  const { data, error, count } = await sc.from('post_entity_mentions')
    .select('post_id,start_char,end_char,event_id,place_id', { count: 'exact' })
    .eq('post_id', postId).order('start_char').limit(11);
  return !error && Array.isArray(data) && count === refs.length && data.length === refs.length &&
    refs.every((m, i) => data[i].post_id === postId && data[i].start_char === m.startChar &&
      data[i].end_char === m.endChar && data[i].event_id === (m.type === 'event' ? m.id : null) &&
      data[i].place_id === (m.type === 'place' ? m.id : null));
}

// Keep the original caption intact. Only the automatic handle and hashtag
// parser sees spaces here, so @Harbor 1 cannot notify the user @harbor.
export function userTagText(content: string, refs?: Mention[]) {
  let text = content;
  for (const m of refs ?? []) {
    text = text.slice(0, m.startChar) + ' '.repeat(m.endChar - m.startChar) + text.slice(m.endChar);
  }
  return text;
}

export async function enrichPostSpans(sc: SupabaseClient, req: Request, rows: Post[], viewer: string) {
  req.res?.set('Cache-Control', 'private, no-store');
  const items = rows.map(p => ({ id: p.id, content: p.content ?? '' }));
  const result = await enrichSpans(sc, 'post', items, viewer);
  const sources = new Map(rows.filter(p => p.content?.includes('@')).map(p => [p.id, p]));
  if (!sources.size) return result;
  const ids = [...sources.keys()];
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    try {
      const { data, error, count } = await sc.from('post_entity_mentions')
        .select('post_id,start_char,end_char,event_id,place_id', { count: 'exact' })
        .in('post_id', batch).limit(batch.length * 10);
      if (error || !Array.isArray(data) || count !== data.length) {
        req.log.warn('Post entity mentions unavailable or truncated');
        continue;
      }
      const links: { post: Post; ref: Mention }[] = [];
      for (const row of data) {
        const post = sources.get(row.post_id);
        if (!post || !batch.includes(row.post_id) || !!row.event_id === !!row.place_id) continue;
        const ref: Mention = { type: row.event_id ? 'event' : 'place', id: row.event_id ?? row.place_id,
          startChar: row.start_char, endChar: row.end_char };
        const spans = result[post.id]!;
        // A genuine @harbor elsewhere in the caption can produce a user span
        // at every occurrence. Keep the selected occurrence reserved even
        // when its entity is no longer available to this viewer.
        const outside = (span: { startChar: number; endChar: number }) =>
          span.endChar <= ref.startChar || span.startChar >= ref.endChar;
        spans.tags = spans.tags.filter(outside);
        spans.hashtagUsages = spans.hashtagUsages.filter(outside);
        if (post.author_id !== viewer && (post.location_privacy_mode === undefined || postPlaceWithheld(post))) continue;
        links.push({ post, ref });
      }
      const names = await currentNames(sc, req, viewer, links.map(link => link.ref));
      for (const { post, ref } of links) {
        if (matches(post.content ?? '', ref, names)) {
          result[post.id]!.tags.push({ ...ref, matchToken: names.get(keyOf(ref))! });
        }
      }
      for (const id of batch) result[id]!.tags.sort((a, b) => a.startChar - b.startChar);
    } catch {
      req.log.warn('Post entity mentions withheld on read failure');
    }
  }
  return result;
}
