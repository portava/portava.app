/**
 * SearchSuggestionsPanel — grouped live suggestions under the global search bar.
 *
 * Shown while the user is typing (before they submit a full search). Renders:
 *   1. "Search for «q»" row — always first, submits the full search.
 *   2. Matching recent searches (client-filtered prefix matches).
 *   3. Grouped entity suggestions from /api/discovery/suggest, each group
 *      labelled with the shared per-type icon so users can tell at a glance
 *      whether a row is a person, city, Gem, event, trip, hashtag, or place.
 *
 * Progressive: previous suggestions stay visible while newer ones load
 * (thin spinner in the "Search for" row signals activity). Taps navigate
 * via the same resolveRoute used by full search results.
 */
import {VisibleRecommendation} from '../discovery/VisibleRecommendation.tsx';
import { ImagePressable } from '../ui/ImagePressable.tsx';
import React from 'react';
import {
  View, Text, Pressable, StyleSheet, ActivityIndicator,
} from 'react-native';
import { ArrowUpRight, Clock, Search } from 'lucide-react-native';
import { TypeIcon } from './searchNav.tsx'; import { factLine } from './resultGroups.ts';
import type { SuggestGroup } from '../../services/discovery.ts';
import type { UnifiedSearchResult, SearchHistoryEntry } from '../../services/discovery.ts';
import { brand, voice } from '../../theme/brand.ts';
import { PlainBottomFiller } from '../../hooks/useBottomInset.ts'; import { SEARCH_PARTIAL_NOTICE } from '../../services/discoveryCoverageNotice.ts';
import { DisplayMediaImage } from '../ui/DisplayMediaImage.tsx'; import { avatarImageUri } from '../../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import { ActionSuggestionRow } from '../../platform/input-assistance/components/ActionSuggestionRow.tsx';
import type { InputSuggestion } from '../../platform/input-assistance/types/inputSuggestion.ts'; import { resultLines } from '../../lib/displayIdentity.ts';

interface Props {
  query: string;
  groups: SuggestGroup[];
  loading: boolean;
  recentSearches: SearchHistoryEntry[];
  onSubmit: (q: string) => void;
  onPickRecent: (entry: SearchHistoryEntry) => void;
  onPickResult: (result: UnifiedSearchResult) => void;
  /** §21 smart-action chips (e.g. "Add Bangkok to your trip"). Rendered above the
   *  entity groups and dispatched via `onPickAction` (NOT a search submit). */
  actionSuggestions?: InputSuggestion[];
  onPickAction?: (suggestion: InputSuggestion) => void;
  /** The suggest read was REFUSED, not empty (`refusal.coverage === 'nothing'`
   *  — the server never reached the table). Absent `groups` are then padding,
   *  not an answer, and the empty-state sentence below would state on the
   *  server's behalf that there is nothing to find. A `partial` refusal is not
   *  this: it carries real groups and renders as the result it is. */
  refused?: boolean; /** census-discovery §80 (DV-83): a PARTIAL answer — the groups are real, some sources were not read. */ incomplete?: boolean;
  /** @deprecated Panel no longer owns a ScrollView; scroll is handled by the search screen. */
  onScroll?: never;
}

/** People are round, everything else is the corner of a photograph or a ticket. */
const FACE = 56;
const isPerson = (type: string) => type === 'travelers' || type === 'buddies' || type === 'person';

function SuggestionAvatar({ item }: { item: UnifiedSearchResult }) {
  const uri = (item.avatarUrl ? avatarImageUri(item.avatarUrl) : item.imageUrl) ?? null; // PRIV-FIX-3: a person's avatar is Portava storage or initials; a place's image is unchanged
  const round = isPerson(item.type) ? styles.round : styles.square;
  const fallback = (
    <View style={[styles.fallback, round]}>
      {item.fallbackInitials && isPerson(item.type) ? (
        <Text style={styles.initials}>{item.fallbackInitials}</Text>
      ) : (
        <TypeIcon type={item.type} size={24} tint={brand.ink} />
      )}
    </View>
  );
  // avatarUrl (profile-media) and imageUrl for people/place results can both
  // point into a private bucket, so this must go through the signed-URL
  // hydration layer (DisplayMediaImage/useHydratedMedia) rather than binding
  // straight to <Image>.
  return (
    <DisplayMediaImage
      uri={uri}
      width={FACE}
      height={FACE}
      style={[styles.picture, round]}
      resizeMode="cover"
      fallback={fallback}
      testID={`suggestion-avatar-${item.type}-${item.id}`}
    />
  );
}

export function SearchSuggestionsPanel({
  query, groups, loading, recentSearches,
  onSubmit, onPickRecent, onPickResult,
  actionSuggestions, onPickAction, refused = false, incomplete = false,
}: Props) {
  const trimmed = query.trim();
  const qLower = trimmed.toLowerCase();

  const matchingRecent = recentSearches
    .filter((r) => {
      const rq = r.query.toLowerCase();
      return rq !== qLower && rq.startsWith(qLower);
    })
    .slice(0, 3);

  const hasAny = groups.some((g) => g.items.length > 0);

  return (
    // Intentionally a plain View — scroll is owned by the search screen.
    // A nested ScrollView here would create a scroll-capture conflict.
    <View>
      {/* Always-first: run the full search */}
      <Pressable accessibilityRole="button" accessibilityLabel={`Search for “${trimmed}”`} accessibilityState={{ busy: loading }}
        style={({ pressed }) => [styles.searchForRow, pressed && styles.pressed]} onPress={() => onSubmit(trimmed)}>
        <View style={styles.searchForIcon}>
          <Search size={23} color={brand.ink} strokeWidth={2.4} />
        </View>
        <Text style={styles.searchForText} numberOfLines={2}>
          Search for “<Text style={styles.searchForQuery}>{trimmed}</Text>”
        </Text>
        {loading && <ActivityIndicator size="small" color={brand.ink} />}
      </Pressable>

      {/* §21 smart-action chips (e.g. "Add Bangkok to your trip") — high intent,
          shown just under the always-first search row and dispatched (not a
          search submit). Only present when the gateway recognised an action. */}
      {actionSuggestions && actionSuggestions.length > 0 && onPickAction ? (
        <View style={styles.actionSection}>
          {actionSuggestions.map((s) => (
            <ActionSuggestionRow key={s.id} suggestion={s} onAction={onPickAction} />
          ))}
        </View>
      ) : null}

      {/* Matching recent searches */}
      {matchingRecent.map((entry) => (
        <Pressable accessibilityRole="button" key={entry.id} style={({ pressed }) => [styles.row, pressed && styles.pressed]} onPress={() => onPickRecent(entry)}>
          <View style={[styles.fallback, styles.round, styles.recentIcon]}>
            <Clock size={23} color={brand.ink} strokeWidth={2.2} />
          </View>
          <View style={styles.rowBody}>
            <Text style={styles.rowTitle} numberOfLines={1}>
              {entry.query.slice(0, trimmed.length)}
              <Text style={styles.rowTitleRest}>{entry.query.slice(trimmed.length)}</Text>
            </Text>
            <Text style={styles.rowSub} numberOfLines={1}>Recent search</Text>
          </View>
          <ArrowUpRight size={20} color={brand.secondary} strokeWidth={2.2} />
        </Pressable>
      ))}

      {/* Grouped entity suggestions */}
      {groups.map((group) => group.items.length === 0 ? null : (
        <View key={group.type}>
          <Text style={styles.groupLabel} accessibilityRole="header">{group.label}</Text>
          {group.items.map((item) => (
            <VisibleRecommendation key={`${item.type}:${item.id}`} item={item.id} token={item.recommendationId}>
            <ImagePressable accessibilityRole="button"
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}
              onPress={() => onPickResult(item)}
            >
              <SuggestionAvatar item={item} />
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle} numberOfLines={1}>{resultLines(item).title}</Text>
                {factLine(item.title, resultLines(item).subtitle, item.locationPreview) !== '' && (
                  <Text style={styles.rowSub} numberOfLines={1}>
                    {factLine(item.title, resultLines(item).subtitle, item.locationPreview)}
                  </Text>
                )}
              </View>
            </ImagePressable></VisibleRecommendation>
          ))}
        </View>
      ))}

      {/* The read failed. Say so — whether or not held groups are on screen,
          because those groups are the PREVIOUS query's answer and nothing here
          refreshed them. Never the empty-state sentence below: the server did
          not look, so "no quick matches" would be our claim, not its answer. */}
      {!loading && refused && (
        <Text style={styles.emptyHint}>
          Suggestions are unavailable right now. You can still try the full search above.
        </Text>
      )}

      {/* Quiet empty state — the Search-for row above remains the primary action */}
      {!loading && !refused && incomplete && (<Text style={styles.emptyHint} testID="search-suggestions-incomplete">{SEARCH_PARTIAL_NOTICE}</Text>)}{/* §80: partial is said, never "no matches" */}{!loading && !refused && !incomplete && !hasAny && matchingRecent.length === 0 && (
        <Text style={styles.emptyHint}>
          No quick matches yet. Keep typing, or search everything.
        </Text>
      )}
      <PlainBottomFiller />
    </View>
  );
}

const styles = StyleSheet.create({
  searchForRow: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 10, minHeight: 76 },
  searchForIcon: { width: FACE, height: FACE, borderRadius: FACE / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.orange },
  searchForText: { flex: 1, ...voice.card, fontSize: 19, lineHeight: 25, fontWeight: '500', color: brand.ink },
  searchForQuery: { fontWeight: '800' },
  actionSection: { marginHorizontal: 20, marginVertical: 6, padding: 6, borderRadius: 24, backgroundColor: brand.soft },
  groupLabel: { ...voice.card, color: brand.ink, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 8 },
  rowBody: { flex: 1, minWidth: 0, gap: 1 },
  rowTitle: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  rowTitleRest: { fontWeight: '500' },
  rowSub: { fontSize: 15, lineHeight: 20, letterSpacing: -0.2, color: brand.secondary },
  round: { borderRadius: FACE / 2 },
  square: { borderRadius: 18 },
  picture: { width: FACE, height: FACE, backgroundColor: brand.soft },
  fallback: { width: FACE, height: FACE, backgroundColor: brand.tint, alignItems: 'center', justifyContent: 'center' },
  recentIcon: { backgroundColor: brand.soft },
  initials: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  emptyHint: { paddingHorizontal: 20, paddingVertical: 14, fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.secondary },
  pressed: { transform: [{ scale: 0.98 }], opacity: 0.85 },
});
