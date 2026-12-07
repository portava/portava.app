import React, { useState } from 'react';
import { View, Text, Pressable, ActivityIndicator } from 'react-native';
import { fetchHiddenTags, fetchHiddenMemoryTags, removeSelfTag, type HiddenTag, type HiddenMemoryTag } from '../services/tagging.ts';
import { respondToMemoryTag } from '../services/memorySocial.ts';

function socialTagLabel(tag: HiddenTag) {
  const date = tag.taggedAt ? new Date(tag.taggedAt).toLocaleDateString() : '';
  return [tag.taggerHandle ? `@${tag.taggerHandle}` : null, tag.sourceType.replace(/_/g, ' '), date].filter(Boolean).join(' · ');
}

function memoryTagLabel(tag: HiddenMemoryTag) {
  const date = tag.taggedAt ? new Date(tag.taggedAt).toLocaleString() : '';
  return [tag.status === 'pending' ? 'Pending' : 'Approved', date, `Memory tag ${tag.id.slice(-8)}`].filter(Boolean).join(' · ');
}

export function HiddenTagReview({ viewerId }: { viewerId?: string | null } = {}) {
  return <>
    <PrivateTagList label="hidden tags" fetchPage={fetchHiddenTags} describe={socialTagLabel} removeTag={removeSelfTag} />
    {viewerId ? <PrivateTagList key={viewerId} label="hidden Memory tags" fetchPage={fetchHiddenMemoryTags}
      describe={memoryTagLabel} removeTag={async id => {
        const result = await respondToMemoryTag(id, viewerId, 'remove', { expectedViewerId: viewerId });
        return { ok: result.ok && result.status === 'removed' };
      }} /> : null}
  </>;
}

interface PrivateTagListProps<Row extends { id: string }> {
  label: string;
  fetchPage: (cursor?: string) => Promise<{ ok: boolean; data?: { tags: Row[]; nextCursor: string | null } }>;
  describe: (row: Row) => string;
  removeTag: (id: string) => Promise<{ ok: boolean }>;
}

function PrivateTagList<Row extends { id: string }>({ label, fetchPage, describe, removeTag }: PrivateTagListProps<Row>) {
  const [tags, setTags] = useState<Row[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await fetchPage(cursor ?? undefined);
      if (!result.ok || !result.data) throw new Error();
      const { tags: page, nextCursor } = result.data;
      setTags(previous => [...(previous ?? []), ...page]);
      setCursor(nextCursor);
    } catch {
      setError(`Could not load ${label}. Try again.`);
    } finally { setBusy(false); }
  }

  async function remove(tag: Row) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await removeTag(tag.id);
      if (!result.ok) throw new Error();
      setTags(previous => previous?.filter(row => row.id !== tag.id) ?? []);
    } catch {
      setError('Could not remove the tag. Try again.');
    } finally { setBusy(false); }
  }

  return (
    <View style={{ padding: 12, gap: 10 }}>
      {tags && <Text accessibilityRole="header">Your {label}</Text>}
      {tags?.length === 0 && <Text>You have no {label}.</Text>}
      {tags?.map(tag => {
        const description = describe(tag);
        return <View key={tag.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Text style={{ flex: 1 }}>{description}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={`Remove tag on ${description}`} disabled={busy} onPress={() => remove(tag)}>
            <Text>Remove</Text>
          </Pressable>
        </View>;
      })}
      {(tags === null || cursor) && <Pressable accessibilityRole="button" disabled={busy} onPress={load}>
        <Text>{tags === null ? `Review ${label} privately` : `Load more ${label}`}</Text>
      </Pressable>}
      {busy && <ActivityIndicator size="small" />}
      {!!error && <Text accessibilityRole="alert">{error}</Text>}
    </View>
  );
}
