/**
 * MentionSuggestionList — suggestion dropdown for MentionInput.
 *
 * Renders a FlatList of entity or hashtag rows above the keyboard.
 * The parent positions it between the message list and the compose bar.
 *
 * Usage:
 *   <MentionSuggestionList
 *     suggestions={suggestions}
 *     loading={loading}
 *     visible={visible}
 *     onSelect={(s) => mentionRef.current?.insertTag(s)}
 *   />
 */
import React from 'react';
import {
  View,
  Text,
  FlatList,
  Pressable,
  ActivityIndicator,
  StyleSheet,
} from 'react-native';
import { CachedImage } from './CachedImage.tsx'; import { avatarImageUri } from '../lib/avatarImageUri.ts'; // PRIV-FIX-3 (census-telegraph §97): an avatar is Portava storage or nothing
import { Hash, User, Briefcase, MapPin, Users, Calendar } from 'lucide-react-native';
import {
  type AnyMentionSuggestion,
  type EntityTagSuggestion,
  type HashtagSuggestion,
} from '../services/tagging.ts';
import { space, avatar } from '../theme/tokens.ts';
import { brand } from '../theme/brand.ts';
import { rowLook } from '../platform/input-assistance/components/rowLook.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

interface MentionSuggestionListProps {
  suggestions: AnyMentionSuggestion[];
  loading: boolean;
  visible: boolean;
  onSelect: (suggestion: AnyMentionSuggestion) => void;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function typeLabel(type: string): string {
  switch (type) {
    case 'user': return 'User';
    case 'trip': return 'Trip';
    case 'circle': return 'Circle';
    case 'place': return 'Place';
    case 'event': return 'Event';
    case 'hashtag': return 'Hashtag';
    default: return type;
  }
}

function TypeIcon({ type, size = 22 }: { type: string; size?: number }) {
  const iconColor = brand.ink;
  switch (type) {
    case 'user': return <User size={size} strokeWidth={2.2} color={iconColor} />;
    case 'trip': return <Briefcase size={size} strokeWidth={2.2} color={iconColor} />;
    case 'circle': return <Users size={size} strokeWidth={2.2} color={iconColor} />;
    case 'place': return <MapPin size={size} strokeWidth={2.2} color={iconColor} />;
    case 'event': return <Calendar size={size} strokeWidth={2.2} color={iconColor} />;
    case 'hashtag': return <Hash size={size} strokeWidth={2.2} color={iconColor} />;
    default: return null;
  }
}

function formatUsageCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

// ── Row components ────────────────────────────────────────────────────────────

function EntityRow({
  item: rawItem,
  onPress,
}: {
  item: EntityTagSuggestion;
  onPress: () => void;
}) { const item = rawItem.type === 'user' ? { ...rawItem, avatarUrl: avatarImageUri(rawItem.avatarUrl) } : rawItem; // PRIV-FIX-3: a person's avatar is Portava storage or the type glyph (the image expression below is unchanged)
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [rowLook.row, styles.row, pressed && rowLook.rowActive]} onPress={onPress}>
      <View style={rowLook.leading}>
        {item.avatarUrl ? (
          <CachedImage source={{ uri: item.avatarUrl }} style={styles.avatar} />
        ) : (
          <TypeIcon type={item.type} />
        )}
      </View>
      <View style={rowLook.body}>
        <Text style={rowLook.title} numberOfLines={1}>
          {item.type === 'user' && item.handle ? `@${item.handle}` : item.name}
        </Text>
        {item.subtitle && !(item.type === 'user' && item.subtitle === `@${item.handle}`) ? (
          <Text style={rowLook.subtitle} numberOfLines={1}>{item.subtitle}</Text>
        ) : null}
      </View>
      <Text style={rowLook.subtitle}>{typeLabel(item.type)}</Text>
    </Pressable>
  );
}

function HashtagRow({
  item,
  onPress,
}: {
  item: HashtagSuggestion;
  onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" style={({ pressed }) => [rowLook.row, styles.row, pressed && rowLook.rowActive]} onPress={onPress}>
      <View style={rowLook.leading}>
        <TypeIcon type="hashtag" />
      </View>
      <View style={rowLook.body}>
        <Text style={rowLook.title} numberOfLines={1}>#{item.slug}</Text>
        <Text style={rowLook.subtitle} numberOfLines={1}>
          {formatUsageCount(item.usageCount)} post{item.usageCount === 1 ? '' : 's'}
          {item.isFollowing ? ' · Following' : ''}
        </Text>
      </View>
      <Text style={rowLook.subtitle}>Hashtag</Text>
    </Pressable>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function MentionSuggestionList({
  suggestions,
  loading,
  visible,
  onSelect,
}: MentionSuggestionListProps) {
  if (!visible) return null;

  return (
    <View style={styles.container}>
      {loading && suggestions.length === 0 ? (
        <View style={styles.loadingRow}>
          <ActivityIndicator size="small" color={brand.ink} />
        </View>
      ) : suggestions.length === 0 ? (
        <View style={styles.emptyRow}>
          <Text style={rowLook.note}>No results</Text>
        </View>
      ) : (
        <FlatList
          data={suggestions}
          keyExtractor={(item) => `${item.type}:${item.id}`}
          keyboardShouldPersistTaps="always"
          style={styles.list}
          renderItem={({ item }) =>
            item.type === 'hashtag' ? (
              <HashtagRow item={item as HashtagSuggestion} onPress={() => onSelect(item)} />
            ) : (
              <EntityRow item={item as EntityTagSuggestion} onPress={() => onSelect(item)} />
            )
          }
        />
      )}
    </View>
  );
}

// ── Styles ────────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: { backgroundColor: brand.paper, maxHeight: 264, paddingHorizontal: space.sm },
  list: { maxHeight: 264 },
  loadingRow: { minHeight: 64, alignItems: 'center', justifyContent: 'center' },
  emptyRow: { minHeight: 64, alignItems: 'center', justifyContent: 'center' },
  row: { paddingHorizontal: space.sm },
  avatar: { width: avatar.s46, height: avatar.s46, borderRadius: avatar.s46 / 2 },
});
