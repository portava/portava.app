/**
 * Stamp collections & catalog — TM-social, PASS-F09.
 *
 * Two views over Stamp System v2:
 *   - Collections: GET /api/stamps/me/collections — each active collection with
 *     how many of its stamps I have earned (unrevoked) out of its total.
 *   - All stamps:  GET /api/stamps/definitions — the active catalog: what can be
 *     earned, grouped by category.
 *
 * States are true ones (DV-83): the stamp router answers 503
 * `feature_not_available` while Stamp System v2 is off, which is shown as
 * "not switched on", not as an outage and not as an empty catalog; a failed
 * read is "couldn't load" with a retry; an empty answer is the empty state.
 * The server fails closed when my earned stamps cannot be read, so a progress
 * bar here is never "0 of N" by accident.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { StampArtwork } from '../src/components/StampArtwork.tsx';
import { returnToPreviousScreen } from '../src/components/ui/RouteBackButton.tsx';
import { usePrivateSurfaceKey } from '../src/hooks/usePrivateSurfaceKey.ts';
import { normalizeRarity, RARITY_LABEL } from '../src/lib/stampRarity.ts';
import { Layers, Tag, Check, Award, ChevronDown, ChevronUp } from 'lucide-react-native';
import { BookFacts, BookPage, BookWaiting } from '../src/features/passport/book.tsx';
import { EmptyState } from '../src/components/ui/EmptyState';
import { ErrorState } from '../src/components/ui/ErrorState';
import {
  getMyStampCollections, getStampCatalog,
  type StampCollectionProgress, type StampCatalogEntry, type StampBrowseResult,
} from '../src/services/stamps';
import { brand, corner, TILT_DEG, voice } from '../src/theme/brand.ts';
import { icon } from '../src/theme/tokens.ts';
import { useNavBarScrollHandler, NavBarFiller } from '../src/hooks/useNavBarCollapse';

type View_ = 'collections' | 'catalog';
type Load<T> = { state: 'loading' } | { state: 'disabled' } | { state: 'error' } | { state: 'ok'; data: T };

function toLoad<T>(r: StampBrowseResult<T>): Load<T> {
  if (r.ok) return { state: 'ok', data: r.data };
  return r.disabled ? { state: 'disabled' } : { state: 'error' };
}

/** A stamp as it lies in the album: struck where it is earned, only its place where it is still to collect. */
function AlbumPrint({ item, size = 72 }: { size?: number; item: {id: string; name: string; city?: string | null; country?: string | null; earned?: boolean} }) {
  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[s.print, item.earned === false && s.missing]}>
      <View style={item.earned === false && s.open}>
        <StampArtwork plate stamp={{
          id: item.id, kind: item.city ? 'city' : 'plan', label: item.name,
          city: item.city, country: item.country, earnedAt: '',
        }} size={size} />
      </View>
    </View>
  );
}

function CollectionCard({ c }: { c: StampCollectionProgress }) {
  const [expanded, setExpanded] = useState(false);
  const items = c.items ?? [];
  const next = items.find(item => !item.earned);
  const pct = c.total > 0 ? Math.min(1, c.earned / c.total) : 0;
  // The whole album is one press away: folded up, the card shows what is earned and the place that is next.
  const strip = [...items.filter(item => item.earned).slice(0, 3), ...(next ? [next] : [])];
  return (
    <View style={s.card} testID={`stamp-collection-${c.id}`}>
      <View style={s.cardHead}>
        <Text style={s.cardTitle}>{c.name}</Text>
        {c.complete ? (
          <View style={s.full}><Award size={20} strokeWidth={2.4} color={brand.ink} /><Text style={s.fullText}>Complete</Text></View>
        ) : <Text style={s.count} maxFontSizeMultiplier={1.5}>{`${c.earned} of ${c.total}`}</Text>}
      </View>
      {c.description ? <Text style={s.desc} numberOfLines={2}>{c.description}</Text> : null}
      <View
        style={s.track}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={c.name}
        accessibilityValue={{ min: 0, max: c.total, now: c.earned }}
      >
        <View style={[s.fill, { width: `${Math.round(pct * 100)}%` }]} />
      </View>
      {!expanded && strip.length > 0 ? <View style={s.strip}>{strip.map(item => <AlbumPrint key={item.id} item={item} size={60} />)}</View> : null}
      {expanded && items.map(item => (
        <View key={item.id} style={s.item}>
          <AlbumPrint item={item} />
          <View style={s.words}>
            <Text style={s.rowTitle}>{item.name}</Text>
            <View style={s.state}>
              {item.earned ? <View style={s.tick}><Check size={13} strokeWidth={3.4} color={brand.ink} /></View> : null}
              <Text style={s.rowMeta}>{item.earned ? 'Earned' : 'To collect'}{item.rarity ? ` · ${RARITY_LABEL[normalizeRarity(item.rarity)]}` : null}</Text>
            </View>
            {!!item.description && <Text style={s.desc}>{item.description}</Text>}
          </View>
        </View>
      ))}
      {items.length > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }} aria-expanded={expanded}
          accessibilityLabel={`${expanded ? 'Hide' : 'Show'} stamps in ${c.name}`}
          onPress={() => setExpanded(open => !open)}
          style={({ pressed }) => [s.disclosure, pressed && s.pressed]}
        >
          <Text style={s.disclosureText}>{expanded ? 'Hide stamps' : next ? `Next up · ${next.name}` : 'View earned stamps'}</Text>
          {expanded ? <ChevronUp size={20} strokeWidth={2.4} color={brand.ink} /> : <ChevronDown size={20} strokeWidth={2.4} color={brand.ink} />}
        </Pressable>
      )}
    </View>
  );
}

function CatalogRow({ d }: { d: StampCatalogEntry }) {
  const where = [d.city, d.country].filter(Boolean).join(', ');
  return (
    <View style={s.row} testID={`stamp-def-${d.id}`}>
      <AlbumPrint item={d} size={84} />
      <View style={s.words}>
        <Text style={s.rowTitle} numberOfLines={2}>{d.name}</Text>
        <Text style={[s.rowMeta, s.asName]} numberOfLines={2}>
          {[d.stampType.replace(/_/g, ' '), d.rarity, where || null].filter(Boolean).join(' · ')}
        </Text>
        {d.description ? <Text style={s.desc} numberOfLines={2}>{d.description}</Text> : null}
      </View>
    </View>
  );
}

export default function StampCollectionsScreen() {
  return <StampCollections key={usePrivateSurfaceKey()} />;
}

function StampCollections() {
  const navBarScrollHandler = useNavBarScrollHandler();
  const [view, setView] = useState<View_>('collections');
  const [collections, setCollections] = useState<Load<StampCollectionProgress[]>>({ state: 'loading' });
  const [catalog, setCatalog] = useState<Load<StampCatalogEntry[]>>({ state: 'loading' });

  const loadCollections = useCallback(async () => {
    setCollections({ state: 'loading' });
    setCollections(toLoad(await getMyStampCollections()));
  }, []);
  const loadCatalog = useCallback(async () => {
    setCatalog({ state: 'loading' });
    setCatalog(toLoad(await getStampCatalog()));
  }, []);

  // Load each view once, on first show; after that, retry is explicit.
  const started = useRef<Record<View_, boolean>>({ collections: false, catalog: false });
  useEffect(() => {
    if (started.current[view]) return;
    started.current[view] = true;
    void (view === 'collections' ? loadCollections() : loadCatalog());
  }, [view, loadCollections, loadCatalog]);

  const current = view === 'collections' ? collections : catalog;
  const retry = view === 'collections' ? loadCollections : loadCatalog;

  let body: React.ReactNode;
  if (current.state === 'loading') {
    body = <BookWaiting label={view === 'collections' ? 'Loading your collections' : 'Loading the stamp catalog'} tall={210} testID="stamp-collections-loading" />;
  } else if (current.state === 'disabled') {
    body = (
      <EmptyState
        icon={Tag}
        title="Stamp collections aren't switched on yet"
        description="They'll appear here once stamps are enabled for your account."
      />
    );
  } else if (current.state === 'error') {
    body = <ErrorState message={view === 'collections' ? "We couldn't load your collections." : "We couldn't load the stamp catalog."} onRetry={() => { void retry(); }} />;
  } else if (view === 'collections') {
    const list = (current as { state: 'ok'; data: StampCollectionProgress[] }).data;
    body = list.length === 0
      ? <EmptyState icon={Layers} title="No collections yet" description="Stamp collections will appear here when Rumazi publishes them." />
      : <View style={s.cards}>{list.map((c) => <CollectionCard key={c.id} c={c} />)}</View>;
  } else {
    const list = (current as { state: 'ok'; data: StampCatalogEntry[] }).data;
    if (list.length === 0) {
      body = <EmptyState icon={Tag} title="No stamps in the catalog" description="There are no active stamps to earn right now." />;
    } else {
      const groups = new Map<string, StampCatalogEntry[]>();
      for (const d of list) {
        const k = d.category ?? 'other';
        groups.set(k, [...(groups.get(k) ?? []), d]);
      }
      body = (
        <View style={s.groups}>
          {[...groups.entries()].map(([cat, defs]) => (
            <View key={cat}>
              <Text accessibilityRole="header" style={[s.groupLabel, s.asName]}>{cat.replace(/_/g, ' ')}</Text>
              {defs.map((d) => <CatalogRow key={d.id} d={d} />)}
            </View>
          ))}
        </View>
      );
    }
  }

  const mine = collections.state === 'ok' ? collections.data : [];
  return (
    <BookPage
      name="Stamp collections" lead="Fill every" accent="page"
      onBack={() => returnToPreviousScreen('/stamps')} backLabel="Back"
      scroll={{ onScroll: navBarScrollHandler }}
      cover={
        <>
          {mine.length > 0 ? (
            <BookFacts onInk style={s.facts} facts={[
              { value: mine.length, label: mine.length === 1 ? 'collection' : 'collections' },
              { value: mine.filter(c => c.complete).length, label: 'complete' },
            ]} />
          ) : null}
          <View style={s.segRow} accessibilityRole="tablist">
            {([['collections', 'Collections'], ['catalog', 'All stamps']] as const).map(([k, label]) => (
              <Pressable
                key={k}
                style={({ pressed }) => [s.seg, view === k && s.segActive, pressed && s.pressed]}
                onPress={() => setView(k)}
                accessibilityRole="tab"
                accessibilityState={{ selected: view === k }} aria-selected={view === k}
                testID={`stamp-collections-seg-${k}`}
              >
                <Text style={[s.segText, view === k && s.segTextActive]}>{label}</Text>
              </Pressable>
            ))}
          </View>
        </>
      }
      end={<NavBarFiller />}
    >
      {body}
    </BookPage>
  );
}

const s = StyleSheet.create({
  facts: { paddingHorizontal: 24, marginTop: 16 },
  segRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 20, marginTop: 24 },
  seg: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 20, paddingVertical: 12, borderRadius: 24, backgroundColor: brand.inkLine },
  segActive: { backgroundColor: brand.paper },
  segText: { ...voice.button, color: brand.paper },
  segTextActive: { color: brand.ink },
  cards: { gap: 14, paddingHorizontal: 16, paddingTop: 20 },
  card: { backgroundColor: brand.soft, borderRadius: corner.card, padding: 20, gap: 12 },
  cardHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 14, rowGap: 2 },
  cardTitle: { ...voice.section, color: brand.ink, flexShrink: 1 },
  count: { ...voice.section, color: brand.strong, fontVariant: ['tabular-nums'] },
  full: { flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 18, backgroundColor: brand.orange, paddingLeft: 11, paddingRight: 14, paddingVertical: 7 },
  fullText: { ...voice.button, color: brand.ink },
  desc: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary },
  track: { height: 12, borderRadius: 6, backgroundColor: '#E1E2E7', overflow: 'hidden', marginTop: 2 },
  fill: { height: 12, borderRadius: 6, backgroundColor: brand.orange },
  strip: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingTop: 10, paddingBottom: 4 },
  print: { transform: [{ rotate: TILT_DEG }] },
  missing: { borderRadius: 15, borderWidth: 2, borderStyle: 'dashed', borderColor: '#A9AAB4', margin: -2 },
  open: { opacity: 0.32 },
  disclosure: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10 },
  disclosureText: { ...voice.button, fontSize: 17, lineHeight: 22, color: brand.ink, flex: 1 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 20, paddingVertical: 10, paddingLeft: 4 },
  words: { flex: 1, gap: 3 },
  state: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  tick: { width: icon.s20, height: icon.s20, borderRadius: icon.s20 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },
  groups: { paddingHorizontal: 20, paddingTop: 26, gap: 30 },
  groupLabel: { ...voice.section, color: brand.ink, marginBottom: 6 },
  asName: { textTransform: 'capitalize' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 22, paddingVertical: 14, paddingLeft: 4 },
  rowTitle: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.55, color: brand.ink },
  rowMeta: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary, flexShrink: 1 },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },
});
