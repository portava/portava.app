import type { Request } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { enrichSpans } from '../lib/enrichSpans.js';
import { postPlaceWithheld, type CreatePostInput } from '../lib/postSchemas.js';
import { governDiscoveryPlaces } from '../lib/discoveryPlaceGovernance.js'; import { placesOfOpenAuthors } from '../lib/discoveryCacheEligibility.js';
import { readBlockExclusions } from '../lib/exclusionSet.js';
import { isKillSwitchEngaged } from '../lib/featureFlags.js';
import { BROWSE_STATES, visibleMentionEvents } from './events.js'; import { isTableAbsentError } from '../lib/tableAbsence.js';

type Mention = NonNullable<CreatePostInput['entityMentions']>[number];
type Post = { id: string; content?: string | null; author_id?: string; location_privacy_mode?: string | null };
const keyOf = (m: Mention) => m.type + ':' + m.id;

export async function currentMentionPlaces(sc: SupabaseClient, viewer: string, ids: string[]) {
  if (!ids.length) return [];
  const { data, error } = await sc.from('discovery_places').select('id,name,city,place_type,submitted_by')
    .in('id', ids).eq('status', 'active').limit(ids.length);
  if (error || !Array.isArray(data)) throw new Error('Place read unavailable');
  const visible = await governDiscoveryPlaces(sc, data, row => row.id);
  const open = visible.readable ? await placesOfOpenAuthors(sc, viewer, visible.rows, 'post mention places', { suggested: false }) : null; if (!open?.readable) throw new Error('Place visibility unavailable');
  return open.rows; // as the picker of tags.ts: nothing from behind a block or of a closed account; a muted author's place stays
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
    for (const p of await currentMentionPlaces(sc, viewer, batch)) names.set('place:' + p.id, p.name);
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
// `none`: the first request stored no links, and nothing says that it was sent
// other ones than this retry. `other`: they differ. `unreadable`: not known.
export async function savedMentionReceipt(sc: SupabaseClient, post: { id: string; content?: string | null }, refs: Mention[]): Promise<'same' | 'none' | 'other' | 'unreadable'> {
  const { data, error, count } = await sc.from('post_entity_mentions')
    .select('post_id,start_char,end_char,event_id,place_id', { count: 'exact' })
    .eq('post_id', post.id).order('start_char').limit(11);
  if (error && !refs.length && isTableAbsentError(error)) return 'same'; // without the table there are no links
  if (error || !Array.isArray(data)) return 'unreadable';
  if (refs.length && !data.length && count === 0) {
    const names = linkedNames(post.content, refs), noted = await notedNames(sc, post.id);
    return names.length === refs.length && (!noted.length || [...names].sort().join('\n') === [...noted].sort().join('\n')) ? 'none' : 'other';
  }
  return count === refs.length && data.length === refs.length &&
    refs.every((m, i) => data[i].post_id === post.id && data[i].start_char === m.startChar &&
      data[i].end_char === m.endChar && data[i].event_id === (m.type === 'event' ? m.id : null) &&
      data[i].place_id === (m.type === 'place' ? m.id : null)) ? 'same' : 'other';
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

// A post can lose its links before it is out: they could not be saved, or an edit
// of the caption retired them (4375). Its text alone would then name the person
// @harbor instead of "@harbor night". So the names are noted with the post, and
// nobody is taken for one of them. The links themselves stay away.
type NotedPost = { id: string; author_id: string; content?: string | null };

const linkedNames = (content: string | null | undefined, spans: { startChar: number; endChar: number }[]) =>
  spans.map(m => (content ?? '').slice(m.startChar, m.endChar)).filter(name => name.startsWith('@'));

async function noteNames(sc: SupabaseClient, post: NotedPost, spans: { startChar: number; endChar: number }[]): Promise<boolean> {
  const names = linkedNames(post.content, spans);
  const { error } = await sc.from('delayed_post_location_events').insert({
    post_id: post.id, user_id: post.author_id, event_type: 'privacy_changed', metadata: { entity_names: names },
  });
  return !error;
}

async function notedNames(sc: SupabaseClient, postId: string): Promise<string[]> {
  const { data, error } = await sc.from('delayed_post_location_events').select('metadata').eq('post_id', postId)
    .eq('event_type', 'privacy_changed').not('metadata->entity_names', 'is', null).order('created_at', { ascending: false }).limit(1);
  if (error) throw error;
  const names = (data?.[0]?.metadata as { entity_names?: unknown } | null | undefined)?.entity_names;
  return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string') : [];
}

/**
 * `posts.source` of a post that was sent with links. It is written with the post itself, so
 * it is there when nothing else is: the server stopped before the links were stored, or the
 * linked event or place was deleted, which deletes the link (4375).
 */
export const LINKED_POST_SOURCE = 'api_server_linked';

async function sentWithLinks(sc: SupabaseClient, postId: string): Promise<boolean> {
  const { data, error } = await sc.from('posts').select('source').eq('id', postId).maybeSingle();
  if (error) throw error;
  return (data as { source?: string | null } | null)?.source === LINKED_POST_SOURCE;
}

/** After links could not be saved. False: neither they nor their names are known to be stored. */
export async function noteUnsavedNames(sc: SupabaseClient, post: NotedPost, refs: Mention[]): Promise<boolean> {
  try {
    const links = await sc.from('post_entity_mentions').select('post_id,start_char').eq('post_id', post.id).limit(1);
    if (links.error) return false;
    return !!links.data?.length || (await notedNames(sc, post.id)).length > 0 || await noteNames(sc, post, refs);
  } catch { return false; }
}

/** Before a caption changes. False: what it links could not be read or noted, so it must not change now. */
export async function noteRetiringNames(sc: SupabaseClient, post: NotedPost): Promise<boolean> {
  if (!post.content?.includes('@')) return true;
  try {
    const { data, error } = await sc.from('post_entity_mentions').select('start_char,end_char').eq('post_id', post.id);
    if (error) return isTableAbsentError(error) || error.code === 'SCHEMA_MISSING'; // without the table there are no links
    return !data?.length || await noteNames(sc, post, data.map(row => ({ startChar: row.start_char, endChar: row.end_char })));
  } catch { return false; }
}

/** What the handle and hashtag parser reads of a post. Throws when it cannot be known which names were linked. */
export async function handleText(sc: SupabaseClient, postId: string, content: string, refs?: Mention[]): Promise<string> {
  if (refs?.length || !content.includes('@')) return userTagText(content, refs);
  let text = content;
  const noted = await notedNames(sc, postId);
  // It was sent with links, and what they covered is not known: nobody is taken for a part of one. Its hashtags still count.
  if (!noted.length && await sentWithLinks(sc, postId)) return content.replace(/@/g, ' ');
  // Each name as often as it was linked, the longest first. One that is a single word is not the start of a longer handle.
  for (const name of noted.sort((a, b) => b.length - a.length)) {
    const literal = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(/^@\w+$/.test(name) ? literal + '(?!\\w)' : literal, 'i'), found => ' '.repeat(found.length));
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
