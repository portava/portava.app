import React, { useState } from 'react';
import { View, Text, Pressable, ActivityIndicator } from 'react-native';
import { fetchHiddenTags, removeSelfTag, type HiddenTag } from '../services/tagging.ts';

export function HiddenTagReview() {
  const [tags, setTags] = useState<HiddenTag[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await fetchHiddenTags(cursor ?? undefined);
      if (!result.ok || !result.data) throw new Error();
      const { tags: page, nextCursor } = result.data;
      setTags(previous => [...(previous ?? []), ...page]);
      setCursor(nextCursor);
    } catch {
      setError('Could not load hidden tags. Try again.');
    } finally { setBusy(false); }
  }

  async function remove(tag: HiddenTag) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await removeSelfTag(tag.id);
      if (!result.ok) throw new Error();
      setTags(previous => previous?.filter(row => row.id !== tag.id) ?? []);
    } catch {
      setError('Could not remove the tag. Try again.');
    } finally { setBusy(false); }
  }

  return (
    <View style={{ padding: 12, gap: 10 }}>
      {tags && <Text accessibilityRole="header">Your hidden tags</Text>}
      {tags?.length === 0 && <Text>You have no hidden tags.</Text>}
      {tags?.map(tag => {
        const date = tag.taggedAt ? new Date(tag.taggedAt).toLocaleDateString() : '';
        const label = [tag.taggerHandle ? `@${tag.taggerHandle}` : null, tag.sourceType.replace(/_/g, ' '), date].filter(Boolean).join(' · ');
        return <View key={tag.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Text style={{ flex: 1 }}>{label}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={`Remove tag on ${label}`} disabled={busy} onPress={() => remove(tag)}>
            <Text>Remove</Text>
          </Pressable>
        </View>;
      })}
      {(tags === null || cursor) && <Pressable accessibilityRole="button" disabled={busy} onPress={load}>
        <Text>{tags === null ? 'Review hidden tags privately' : 'Load more hidden tags'}</Text>
      </Pressable>}
      {busy && <ActivityIndicator size="small" />}
      {!!error && <Text accessibilityRole="alert">{error}</Text>}
    </View>
  );
}
