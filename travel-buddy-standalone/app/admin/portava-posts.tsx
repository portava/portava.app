/**
 * Admin — @Portava post list.
 *
 * Lists all posts authored by the @portava account with status badges
 * (scheduled / live / cancelled) and swipe-to-delete for scheduled items.
 *
 * Requires admin role (enforced by useRequireAdmin hook + server-side).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, RefreshControl, Text } from 'react-native';
import { router } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { CalendarX, EyeOff, PencilLine, Plus, Sparkles } from 'lucide-react-native';
import { AdminActions, AdminButton, AdminEmpty, AdminError, AdminFacts, AdminFilters, AdminLoading, AdminMore, AdminPage, AdminRecord, StatusWord, adminLook, excerpt, inWords, type AdminTone } from '../../src/components/admin/AdminKit';
import { brand } from '../../src/theme/brand';
import { ListNotRefreshed } from '../../src/components/ui/ListNotRefreshed';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin';
import { useSession } from '../../src/context/SessionContext';
import { adminDelete, adminGet } from '../../src/services/adminApi'; import { staffErrorCopy } from '../../src/lib/errorCopy';

// ── Types ──────────────────────────────────────────────────────────────────────

interface PortavaPost {
  id: string;
  content: string;
  category: string | null;
  postStatus: string;
  scheduledAt: string | null;
  publishedAt: string | null;
  visibility: string;
  mediaUrls: string[];
  mediaCount?: number;
  locationCity: string | null;
  locationCountry: string | null;
  status: string;
  createdAt: string;
  updatedAt: string | null;
}

interface ListResponse {
  posts: PortavaPost[];
  total: number;
  page: number;
}

// ── Filters ───────────────────────────────────────────────────────────────────

const STATUS_FILTERS = [
  { key: 'all',       label: 'All' },
  { key: 'scheduled', label: 'Scheduled' },
  { key: 'published', label: 'Live' },
  { key: 'cancelled', label: 'Cancelled' },
] as const;

type StatusKey = (typeof STATUS_FILTERS)[number]['key'];

const CATEGORY_FILTERS = [
  { key: '',                      label: 'All categories' },
  { key: 'hidden_gem',            label: 'Hidden gem' },
  { key: 'inspiration',           label: 'Inspiration' },
  { key: 'festival',              label: 'Festival' },
  { key: 'restaurant',            label: 'Restaurant' },
  { key: 'beach_resort',          label: 'Beach resort' },
  { key: 'nightlife',             label: 'Nightlife' },
  { key: 'neighborhood',          label: 'Neighborhood' },
  { key: 'trending_destination',  label: 'Trending destination' },
  { key: 'travel_tip',            label: 'Travel tip' },
  { key: 'hotel',                 label: 'Hotel' },
  { key: 'featured_creator',      label: 'Featured creator' },
  { key: 'destination_of_week',   label: 'Destination of the week' },
  { key: 'community_spotlight',   label: 'Community spotlight' },
] as const;

// ── Badge helpers ─────────────────────────────────────────────────────────────

const STATUS: Record<string, { label: string; tone: AdminTone }> = {
  pending_delay: { label: 'Scheduled', tone: 'wait' },
  published:     { label: 'Live',      tone: 'good' },
  canceled:      { label: 'Cancelled', tone: 'off' },
};

function fmtDate(iso: string | null): string {
  if (!iso) return 'Not known';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
/** A post for its buttons: how it begins, or since when it is there when it has only photos. */
const nameOf = (post: PortavaPost) => excerpt(post.content) || `Post without words, created ${fmtDate(post.createdAt)}`;

// ── Main component ────────────────────────────────────────────────────────────

export default function PortavaPostsScreen() {
  useRequireAdmin();
  const { isAuthed, loading: sessionLoading } = useSession();

  const [posts, setPosts]           = useState<PortavaPost[]>([]);
  const [total, setTotal]           = useState(0);
  const [page, setPage]             = useState(1);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError]           = useState<string | null>(null);
  // What got no answer while rows were on the screen: a refresh, or the next page. The rows stay, and the list says so.
  const [stale, setStale] = useState(false), [cut, setCut] = useState(false), [adding, setAdding] = useState(false);
  const turn = useRef(0), firstPage = useRef(false), wanted = useRef(0); // while the first page is read, the next one waits: `wanted` is its number
  const [statusFilter, setStatus]   = useState<StatusKey>('all');
  const [categoryFilter, setCategory] = useState('');
  const [deleting, setDeleting]       = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const load = useCallback(async function read(p = 1, how: 'open' | 'refresh' | 'more' = 'open'): Promise<void> {
    if (!isAuthed) return; if (how === 'more' && firstPage.current) { wanted.current = p; setAdding(true); return; }
    const mine = ++turn.current; firstPage.current = how !== 'more';
    if (how === 'open') { wanted.current = 0; setLoading(true); setRefreshing(false); } else if (how === 'more') setAdding(true);
    const qs = new URLSearchParams({ page: String(p), limit: '30' });
    if (statusFilter !== 'all') qs.set('status', statusFilter);
    if (categoryFilter) qs.set('category', categoryFilter);
    const res = await adminGet<ListResponse>(`/api/admin/portava/posts?${qs}`);
    if (!mounted.current || mine !== turn.current) return; // a newer read took its place
    const next = wanted.current; wanted.current = 0; firstPage.current = false; setLoading(false); setRefreshing(false); setAdding(false);
    if (!res.ok && res.temporary && how !== 'open') { if (how === 'more') setCut(true); else setStale(true); if (next) void read(next, 'more'); return; }
    setCut(false); if (how !== 'more') setStale(false);
    setError(res.ok ? null : staffErrorCopy(res.error, 'The posts could not be loaded.'));
    if (!res.ok) return;
    setPosts((prev) => how === 'more' ? [...prev, ...res.data.posts] : res.data.posts);
    setTotal(res.data.total);
    setPage(p); if (next && res.data.total > p * 30) void read(p + 1, 'more'); // the end of the list was reached meanwhile, and the list says that only once
  }, [isAuthed, statusFilter, categoryFilter]);

  useEffect(() => {
    if (sessionLoading || !isAuthed) return;
    void load(1);
  }, [load, isAuthed, sessionLoading]);

  const onRefresh = () => { setRefreshing(true); void load(1, 'refresh'); };

  const onLoadMore = () => {
    const totalPages = Math.ceil(total / 30);
    if (page < totalPages && !loading && !adding && !cut) void load(page + 1, 'more'); // after a failure only on "Try again"
  };

  const onDelete = (post: PortavaPost) => {
    const isScheduled = post.postStatus === 'pending_delay';
    const action = `${isScheduled ? 'Cancel this scheduled post?' : 'Unpublish this post?'}\n\n${post.content.trim() ? `"${excerpt(post.content, 90)}"` : nameOf(post)}`;
    Alert.alert(
      isScheduled ? 'Cancel post' : 'Unpublish post',
      action,
      [
        { text: 'No', style: 'cancel' },
        {
          text: isScheduled ? 'Cancel post' : 'Unpublish',
          style: 'destructive',
          onPress: async () => {
            setDeleting(post.id);
            const res = await adminDelete(`/api/admin/portava/posts/${post.id}`);
            if (!mounted.current) return;
            setDeleting(null);
            if (!res.ok) {
              Alert.alert(res.uncertain ? 'No reply yet' : 'There was a problem', staffErrorCopy(res.error, 'The post was not taken down.')); if (res.uncertain) onRefresh(); // the list shows what was done
              return;
            }
            setPosts((prev) => prev.filter((p) => p.id !== post.id));
            setTotal((t) => Math.max(0, t - 1));
          },
        },
      ],
    );
  };

  return (
    <AdminPage title="Rumazi posts" subtitle={loading || error ? undefined : `${total} total`} onBack={() => returnToPreviousScreen('/profile/edit/connected')}
      top={<>
        <AdminActions>
          <AdminButton large tone="main" icon={Plus} label="New post" onPress={() => router.push('/admin/portava-post' as any)} />
          <AdminButton large icon={Sparkles} label="Featured" onPress={() => router.push('/admin/featured' as any)} />
        </AdminActions>
        <AdminFilters choices={STATUS_FILTERS} value={statusFilter} onChange={setStatus} />
        <AdminFilters choices={CATEGORY_FILTERS} value={categoryFilter} onChange={setCategory} />
      </>}
    >
      {loading && !refreshing ? <AdminLoading label="Loading the posts" /> : error ? (
        <AdminError message={error} retryLabel="Retry" onRetry={() => { void load(1); }} />
      ) : (
        <FlatList
          data={posts}
          keyExtractor={(p) => p.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
          onEndReached={onLoadMore}
          onEndReachedThreshold={0.3}
          contentContainerStyle={adminLook.list}
          ListHeaderComponent={stale && posts.length > 0 ? <ListNotRefreshed onRetry={onRefresh} /> : null}
          ListFooterComponent={<AdminMore what="posts" loading={adding} failed={cut} onRetry={() => { void load(page + 1, 'more'); }} />}
          ListEmptyComponent={stale ? <AdminError inList message="The posts could not be loaded." retryLabel="Retry" onRetry={() => { void load(1); }} /> : <AdminEmpty inList icon={PencilLine} message="No posts yet" />}
          renderItem={({ item: post }) => {
            const status = STATUS[post.postStatus];
            const isDeletable = post.postStatus === 'pending_delay' || post.postStatus === 'published', scheduled = post.postStatus === 'pending_delay';
            return (
              <AdminRecord
                title={post.category ? inWords(post.category) : 'No category'} status={<StatusWord state={post.postStatus} label={status?.label} tone={status?.tone} />}
                side={<AdminFacts columns facts={[
                  post.locationCity && ['Place', `${post.locationCity}${post.locationCountry ? `, ${post.locationCountry}` : ''}`],
                  (post.mediaCount ?? post.mediaUrls.length) > 0 && ['Media', post.mediaCount ?? post.mediaUrls.length],
                  scheduled && post.scheduledAt ? ['Scheduled', fmtDate(post.scheduledAt)] : post.publishedAt ? ['Published', fmtDate(post.publishedAt)] : null,
                  ['Created', fmtDate(post.createdAt)],
                ]} />}
                actions={isDeletable && (
                  <AdminActions>
                    <AdminButton tone="primary" icon={PencilLine} label="Edit" accessibilityLabel={`Edit. ${nameOf(post)}`}
                      onPress={() =>
                        router.push({
                          pathname: '/admin/portava-post-edit' as any,
                          params: { postJson: JSON.stringify(post) },
                        })
                      }
                    />
                    <AdminButton tone="danger" icon={scheduled ? CalendarX : EyeOff} label={scheduled ? 'Cancel' : 'Unpublish'} accessibilityLabel={`${scheduled ? 'Cancel' : 'Unpublish'}. ${nameOf(post)}`} busy={deleting === post.id} onPress={() => onDelete(post)} disabled={deleting === post.id} />
                  </AdminActions>
                )}
              >
                <Text style={adminLook.body} numberOfLines={3}>{post.content}</Text>
              </AdminRecord>
            );
          }}
        />
      )}
    </AdminPage>
  );
}
