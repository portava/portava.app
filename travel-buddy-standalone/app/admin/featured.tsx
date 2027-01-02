/**
 * Admin — Featured by @Portava management screen.
 *
 * Lists all portava_featured rows with status badges and provides a
 * "Reseed from @Portava" action that repopulates the table from @Portava's
 * top posts when the carousel is empty or depleted.
 *
 * Requires admin role (enforced by useRequireAdmin hook + server-side).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, FlatList, RefreshControl, Text } from 'react-native';
import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { Clock, Sparkles, X } from 'lucide-react-native';
import { AdminActions, AdminButton, AdminEmpty, AdminError, AdminFacts, AdminFilters, AdminLoading, AdminMore, AdminNotice, AdminPage, AdminRecord, StatusWord, adminLook, inWords, type AdminTone } from '../../src/components/admin/AdminKit';
import { brand } from '../../src/theme/brand';
import { ListNotRefreshed } from '../../src/components/ui/ListNotRefreshed';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin';
import { useSession } from '../../src/context/SessionContext';
import { adminGet, adminPost } from '../../src/services/adminApi'; import { PROVIDER_ANSWER_MS } from '../../src/lib/answerWithin'; import { staffErrorCopy } from '../../src/lib/errorCopy';

// ── Types ──────────────────────────────────────────────────────────────────────

interface FeaturedPost {
  id: string;
  content: string | null;
  authorId: string;
  primaryMediaType: string | null;
  city: string | null;
  likeCount: number;
  saveCount: number;
}

interface FeaturedItem {
  id: string;
  postId: string;
  category: string;
  featuredAt: string;
  approvedBy: string | null;
  status: string;
  creatorPermissionRequestedAt: string | null;
  creatorPermissionGrantedAt: string | null;
  createdAt: string;
  post: FeaturedPost | null;
}

interface ListResponse {
  items: FeaturedItem[];
  total: number;
  page: number;
}

interface ReseedResponse {
  seeded: number;
  skipped: number;
  categories?: string[];
  seededAt?: string;
  message?: string;
}

// ── Filters ───────────────────────────────────────────────────────────────────

const STATUS_FILTERS = [
  { key: '',                    label: 'All' },
  { key: 'live',                label: 'Live' },
  { key: 'pending_permission',  label: 'Waiting for permission' },
  { key: 'declined',            label: 'Declined' },
] as const;

// ── Helpers ───────────────────────────────────────────────────────────────────

const STATUS: Record<string, { label: string; tone: AdminTone; icon?: typeof X }> = {
  live:               { label: 'Live',                   tone: 'good' },
  pending_permission: { label: 'Waiting for permission', tone: 'wait', icon: Clock },
  declined:           { label: 'Declined',               tone: 'bad', icon: X },
};

function fmtDate(iso: string | null): string {
  if (!iso) return 'Not known';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

// ── Reseed banner ─────────────────────────────────────────────────────────────

interface ReseedBannerProps {
  result: ReseedResponse;
  onDismiss: () => void;
}

function ReseedBanner({ result, onDismiss }: ReseedBannerProps) {
  const noOp = result.seeded === 0;
  return (
    <AdminNotice tone={noOp ? 'info' : 'good'} polite title={noOp ? 'Nothing to seed' : `Seeded ${result.seeded} post${result.seeded === 1 ? '' : 's'}`}
      action={<AdminButton icon={X} label="Dismiss" onPress={onDismiss} />}
    >
      {`${staffErrorCopy(
        result.message,
        `${result.seeded} new featured row${result.seeded === 1 ? '' : 's'} added, ${result.skipped} already live.`)}${result.categories && result.categories.length > 0 ? `\nCategories: ${result.categories.map(inWords).join(', ')}` : ''}`}
    </AdminNotice>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export default function AdminFeaturedScreen() {
  useRequireAdmin();
  const { isAuthed, loading: sessionLoading } = useSession();

  const [items, setItems]           = useState<FeaturedItem[]>([]);
  const [total, setTotal]           = useState(0);
  const [page, setPage]             = useState(1);
  const [loading, setLoading]       = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError]           = useState<string | null>(null);
  // What got no answer while rows were on the screen: a refresh, or the next page. The rows stay, and the list says so.
  const [stale, setStale] = useState(false), [cut, setCut] = useState(false), [adding, setAdding] = useState(false);
  const turn = useRef(0), firstPage = useRef(false), wanted = useRef(0); // while the first page is read, the next one waits: `wanted` is its number
  const [statusFilter, setStatus]   = useState('');
  const [reseeding, setReseeding]   = useState(false);
  const [reseedResult, setReseedResult] = useState<ReseedResponse | null>(null);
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
    if (statusFilter) qs.set('status', statusFilter);
    const res = await adminGet<ListResponse>(`/api/admin/featured?${qs}`);
    if (!mounted.current || mine !== turn.current) return; // a newer read took its place
    const next = wanted.current; wanted.current = 0; firstPage.current = false; setLoading(false); setRefreshing(false); setAdding(false);
    if (!res.ok && res.temporary && how !== 'open') { if (how === 'more') setCut(true); else setStale(true); if (next) void read(next, 'more'); return; }
    setCut(false); if (how !== 'more') setStale(false);
    setError(res.ok ? null : staffErrorCopy(res.error, 'The featured posts could not be loaded.'));
    if (!res.ok) return;
    setItems((prev) => how === 'more' ? [...prev, ...res.data.items] : res.data.items);
    setTotal(res.data.total);
    setPage(p); if (next && res.data.total > p * 30) void read(p + 1, 'more'); // the end of the list was reached meanwhile, and the list says that only once
  }, [isAuthed, statusFilter]);

  useEffect(() => {
    if (sessionLoading || !isAuthed) return;
    void load(1);
  }, [load, isAuthed, sessionLoading]);

  const onRefresh = () => { setRefreshing(true); void load(1, 'refresh'); };

  const onLoadMore = () => {
    const totalPages = Math.ceil(total / 30);
    if (page < totalPages && !loading && !adding && !cut) void load(page + 1, 'more'); // after a failure only on "Try again"
  };

  const onReseed = () => {
    Alert.alert(
      'Reseed from Rumazi?',
      'This will add Rumazi\'s top posts to the Featured carousel for any category that doesn\'t already have a live row. Existing live rows are left unchanged.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Reseed',
          onPress: async () => {
            if (!mounted.current) return;
            setReseeding(true);
            setReseedResult(null);
            const res = await adminPost<ReseedResponse>('/api/admin/featured/reseed', undefined, { limitMs: PROVIDER_ANSWER_MS });
            if (!mounted.current) return;
            setReseeding(false);
            if (!res.ok) {
              Alert.alert('Reseed failed', staffErrorCopy(res.error, 'Please try again.'));
              return;
            }
            setReseedResult(res.data);
            // Reload the list to reflect newly seeded rows
            onRefresh();
          },
        },
      ],
    );
  };

  return (
    <AdminPage title="Featured by Rumazi" subtitle={loading || error ? undefined : `${total} total`} onBack={() => returnToPreviousScreen('/admin/portava-posts')}
      top={<>
        <AdminActions>
          <AdminButton large tone="main" icon={Sparkles} label="Reseed from Rumazi" busy={reseeding} onPress={onReseed} disabled={reseeding} />
        </AdminActions>
        {reseedResult && (
          <ReseedBanner
            result={reseedResult}
            onDismiss={() => setReseedResult(null)}
          />
        )}
        <AdminFilters choices={STATUS_FILTERS} value={statusFilter} onChange={setStatus} />
      </>}
    >
      {loading && !refreshing ? <AdminLoading label="Loading the featured posts" /> : error ? (
        <AdminError message={error} retryLabel="Retry"
          onRetry={() => { void load(1); }} />
      ) : (
        <FlatList
          data={items}
          keyExtractor={(item) => item.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
          onEndReached={onLoadMore}
          onEndReachedThreshold={0.3}
          contentContainerStyle={adminLook.list}
          ListHeaderComponent={stale && items.length > 0 ? <ListNotRefreshed onRetry={onRefresh} /> : null}
          ListFooterComponent={<AdminMore what="featured posts" loading={adding} failed={cut} onRetry={() => { void load(page + 1, 'more'); }} />}
          ListEmptyComponent={stale ? <AdminError inList message="The featured posts could not be loaded." retryLabel="Retry" onRetry={() => { void load(1); }} /> : <AdminEmpty inList icon={Sparkles} message="No featured rows yet" detail={`Press "Reseed from Rumazi" above to fill the Featured carousel from Rumazi's top posts.`} />}
          renderItem={({ item }) => {
            const status = STATUS[item.status];
            return (
              <AdminRecord
                title={inWords(item.category)} status={<StatusWord state={item.status} label={status?.label} tone={status?.tone} icon={status?.icon} />}
                side={<AdminFacts columns facts={[
                  item.post?.city && ['City', item.post.city],
                  item.post && ['Likes', item.post.likeCount],
                  item.post && ['Saves', item.post.saveCount],
                  item.post?.primaryMediaType && ['Media', inWords(item.post.primaryMediaType)],
                  ['Featured', fmtDate(item.featuredAt)],
                  item.status === 'pending_permission' && item.creatorPermissionRequestedAt && ['Permission requested', fmtDate(item.creatorPermissionRequestedAt)],
                  item.status === 'live' && item.creatorPermissionGrantedAt && ['Permission granted', fmtDate(item.creatorPermissionGrantedAt)],
                ]} />}
              >
                {item.post?.content ? (
                  <Text style={adminLook.body} numberOfLines={2}>{item.post.content}</Text>
                ) : null}
              </AdminRecord>
            );
          }}
        />
      )}
    </AdminPage>
  );
}
